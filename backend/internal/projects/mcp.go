package projects

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/wins/jaz/backend/internal/mcpsession"
	"github.com/wins/jaz/backend/internal/storage"
)

// The tools mirror Jaz Cloud's direct project file tools: the same names,
// schemas, limits and results, so an agent sees one contract everywhere.
const (
	listLimit       = 100
	readLimit       = 64 << 10
	searchLimit     = 50
	searchEntries   = 1024
	searchBytes     = 8 << 20
	searchFileBytes = 256 << 10
	excerptRunes    = 300
)

var ErrNotText = errors.New("project file is not UTF-8 text or the offset is not at a character boundary")

// Cloud runs project tools with the signed-in Cloud account and canonical thread.
type Cloud interface {
	CallMCP(ctx context.Context, session storage.Session, body json.RawMessage, bindThread bool) (json.RawMessage, int, error)
}

type SessionLoader interface {
	LoadSession(id string) (storage.Session, error)
}

// MCPTools gives a chat's agent its project's files on demand, so they never
// enter the prompt.
type MCPTools struct {
	Projects *Service
	Sessions SessionLoader
	Cloud    Cloud
}

const (
	listProjectsTool = "list_projects"
	listFilesTool    = "list_project_files"
	readFileTool     = "read_project_file"
	searchFilesTool  = "search_project_files"
)

type projectRef struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Archived bool   `json:"archived,omitempty"`
}

type listProjectsOutput struct {
	Projects []projectRef `json:"projects"`
}

type ListFilesInput struct {
	Project string `json:"project,omitempty"`
	Path    string `json:"path,omitempty"`
	Offset  int    `json:"offset,omitempty"`
	Limit   int    `json:"limit,omitempty"`
}

type ListFilesOutput struct {
	Path       string `json:"path"`
	Entries    []Node `json:"entries"`
	NextOffset int    `json:"next_offset,omitempty"`
}

type ReadFileInput struct {
	Project string `json:"project,omitempty"`
	Path    string `json:"path"`
	Offset  int64  `json:"offset,omitempty"`
	Limit   int    `json:"limit,omitempty"`
}

type ReadFileOutput struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	SizeBytes  int64  `json:"size_bytes"`
	NextOffset *int64 `json:"next_offset,omitempty"`
}

type SearchFilesInput struct {
	Project string `json:"project,omitempty"`
	Query   string `json:"query"`
	Path    string `json:"path,omitempty"`
	Limit   int    `json:"limit,omitempty"`
}

type SearchMatch struct {
	Path    string `json:"path"`
	Line    int    `json:"line,omitempty"`
	Excerpt string `json:"excerpt,omitempty"`
}

type SearchFilesOutput struct {
	Matches   []SearchMatch `json:"matches"`
	Truncated bool          `json:"truncated"`
}

func (t *MCPTools) AddTo(server *mcp.Server) {
	mcp.AddTool(server, &mcp.Tool{
		Name:        listProjectsTool,
		Description: "List accessible projects with their IDs and names.",
		InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false}`),
	}, t.listProjects)
	mcp.AddTool(server, &mcp.Tool{
		Name:        listFilesTool,
		Description: "List files and subdirectories in a folder of a project, without starting a sandbox.",
		InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
			"project":{"type":"string","description":"Project ID or exact name from list_projects. Omit to use the current or coordinated project."},
			"path":{"type":"string","description":"Project-relative directory path. Omit for the project root."},
			"offset":{"type":"integer","minimum":0,"description":"Offset from a previous result's next_offset."},
			"limit":{"type":"integer","minimum":1,"description":"Maximum entries to return, up to 100."}
		}}`),
	}, t.list)
	mcp.AddTool(server, &mcp.Tool{
		Name:        readFileTool,
		Description: "Read UTF-8 text from a file in a project, without starting a sandbox.",
		InputSchema: json.RawMessage(`{"type":"object","required":["path"],"additionalProperties":false,"properties":{
			"project":{"type":"string","description":"Project ID or exact name from list_projects. Omit to use the current or coordinated project."},
			"path":{"type":"string","description":"Project-relative file path."},
			"offset":{"type":"integer","minimum":0,"description":"Byte offset, normally next_offset from a previous result."},
			"limit":{"type":"integer","minimum":1,"description":"Maximum bytes to read, up to 64 KiB."}
		}}`),
	}, t.read)
	mcp.AddTool(server, &mcp.Tool{
		Name:        searchFilesTool,
		Description: "Find paths and matching lines of UTF-8 text in a project, without starting a sandbox. Use a narrower path if results are truncated.",
		InputSchema: json.RawMessage(`{"type":"object","required":["query"],"additionalProperties":false,"properties":{
			"project":{"type":"string","description":"Project ID or exact name from list_projects. Omit to use the current or coordinated project."},
			"query":{"type":"string","description":"Literal case-insensitive search text."},
			"path":{"type":"string","description":"Project-relative directory or file to search. Omit to search the project."},
			"limit":{"type":"integer","minimum":1,"description":"Maximum matches to return, up to 50."}
		}}`),
	}, t.search)
	mcp.AddTool(server, &mcp.Tool{
		Name:        canvasTool,
		Description: "Update the live Project Status Canvas rendered in the project overview right-hand panel. Pass a self-contained HTML fragment or document (up to 200 KiB) summarizing project status, threads, deliverables, and next actions.",
		InputSchema: json.RawMessage(`{"type":"object","required":["html"],"additionalProperties":false,"properties":{
			"html":{"type":"string","description":"Self-contained HTML fragment or document for the Project Status Canvas (max 200 KiB)."},
			"title":{"type":"string","description":"Optional short title for the status canvas."},
			"summary":{"type":"string","description":"Optional concise summary or recap line."},
			"expected_revision":{"type":"integer","minimum":0,"description":"Optional optimistic-concurrency revision from a previous overview read or canvas update."}
		}}`),
	}, t.updateCanvas)
}

func (t *MCPTools) session(req *mcp.CallToolRequest) (storage.Session, error) {
	session, err := t.Sessions.LoadSession(mcpsession.SessionID(req))
	if err != nil {
		return storage.Session{}, errors.New("project tools are available inside a Jaz chat")
	}
	return session, nil
}

func (t *MCPTools) listProjects(ctx context.Context, req *mcp.CallToolRequest, in struct{}) (*mcp.CallToolResult, listProjectsOutput, error) {
	session, err := t.session(req)
	if err != nil {
		return nil, listProjectsOutput{}, err
	}
	if cloudSession(session) {
		out, err := callCloudProjectTool[listProjectsOutput](ctx, t.Cloud, session, listProjectsTool, in)
		return nil, out, err
	}
	projects, err := t.Projects.listRefs()
	return nil, listProjectsOutput{Projects: projects}, err
}

func (s *Service) listRefs() ([]projectRef, error) {
	out := []projectRef{}
	for _, archived := range []bool{false, true} {
		projects, err := s.List(archived)
		if err != nil {
			return nil, err
		}
		for _, project := range projects {
			out = append(out, projectRef{ID: project.ID, Name: project.Name, Archived: project.Archived})
		}
	}
	return out, nil
}

func (t *MCPTools) project(session storage.Session, selector string) (string, error) {
	if selector != "" {
		projects, err := t.Projects.listRefs()
		if err != nil {
			return "", err
		}
		var id string
		var matches int
		for _, project := range projects {
			if project.ID == selector {
				return project.ID, nil
			}
			if project.Name == selector {
				id = project.ID
				matches++
			}
		}
		if matches > 1 {
			return "", errors.New("project name is ambiguous; use a project ID from list_projects")
		}
		if matches == 0 {
			return "", ErrNotFound
		}
		return id, nil
	}
	if session.SpaceID == "" && session.ParentID != "" {
		if parent, err := t.Sessions.LoadSession(session.ParentID); err == nil && parent.SpaceID != "" && !cloudSession(parent) {
			return parent.SpaceID, nil
		}
	}
	id, err := t.Projects.ProjectOf(session)
	if err == nil && id == "" {
		err = errors.New("this chat is not in a project")
	}
	return id, err
}

func (t *MCPTools) list(ctx context.Context, req *mcp.CallToolRequest, in ListFilesInput) (*mcp.CallToolResult, ListFilesOutput, error) {
	session, err := t.session(req)
	if err != nil {
		return nil, ListFilesOutput{}, err
	}
	if cloudSession(session) {
		out, err := callCloudProjectTool[ListFilesOutput](ctx, t.Cloud, session, listFilesTool, in)
		return nil, out, err
	}
	src, rel, err := t.source(session, in.Project, in.Path)
	if err != nil {
		return nil, ListFilesOutput{}, err
	}
	nodes, err := src.list(ctx, rel)
	if err != nil {
		return nil, ListFilesOutput{}, err
	}
	start := min(in.Offset, len(nodes))
	end := min(len(nodes), start+toolLimit(in.Limit, listLimit))
	out := ListFilesOutput{Path: rel, Entries: nodes[start:end]}
	if end < len(nodes) {
		out.NextOffset = end
	}
	return nil, out, nil
}

func (t *MCPTools) read(ctx context.Context, req *mcp.CallToolRequest, in ReadFileInput) (*mcp.CallToolResult, ReadFileOutput, error) {
	session, err := t.session(req)
	if err != nil {
		return nil, ReadFileOutput{}, err
	}
	if cloudSession(session) {
		out, err := callCloudProjectTool[ReadFileOutput](ctx, t.Cloud, session, readFileTool, in)
		return nil, out, err
	}
	src, rel, err := t.source(session, in.Project, in.Path)
	if err != nil {
		return nil, ReadFileOutput{}, err
	}
	limit := toolLimit(in.Limit, readLimit)
	data, size, err := src.read(ctx, rel, in.Offset, int64(limit+utf8.UTFMax-1))
	if err != nil {
		return nil, ReadFileOutput{}, err
	}
	end := min(limit, len(data))
	for end < len(data) && !utf8.RuneStart(data[end]) {
		end++
	}
	if !isText(data[:end]) {
		return nil, ReadFileOutput{}, ErrNotText
	}
	out := ReadFileOutput{Path: rel, Content: string(data[:end]), SizeBytes: size}
	if next := in.Offset + int64(end); next < size {
		out.NextOffset = &next
	}
	return nil, out, nil
}

func (t *MCPTools) search(ctx context.Context, req *mcp.CallToolRequest, in SearchFilesInput) (*mcp.CallToolResult, SearchFilesOutput, error) {
	session, err := t.session(req)
	if err != nil {
		return nil, SearchFilesOutput{}, err
	}
	if cloudSession(session) {
		out, err := callCloudProjectTool[SearchFilesOutput](ctx, t.Cloud, session, searchFilesTool, in)
		return nil, out, err
	}
	query := strings.TrimSpace(in.Query)
	if query == "" || len(query) > 256 || !utf8.ValidString(query) {
		return nil, SearchFilesOutput{}, errors.New("query must be 1 to 256 bytes of UTF-8 text")
	}
	src, rel, err := t.source(session, in.Project, in.Path)
	if err != nil {
		return nil, SearchFilesOutput{}, err
	}
	s := textSearch{
		src:     src,
		pattern: regexp.MustCompile("(?i)" + regexp.QuoteMeta(query)),
		limit:   toolLimit(in.Limit, searchLimit),
		bytes:   searchBytes,
		result:  SearchFilesOutput{Matches: []SearchMatch{}},
	}
	out, err := s.run(ctx, rel)
	return nil, out, err
}

type textSearch struct {
	src     fileSource
	pattern *regexp.Regexp
	limit   int
	bytes   int
	result  SearchFilesOutput
}

// run scans a bounded number of entries and bytes under rel; the agent can
// narrow the path or read the rest of a large file.
func (s *textSearch) run(ctx context.Context, rel string) (SearchFilesOutput, error) {
	root, err := s.src.stat(ctx, rel)
	if err != nil {
		return SearchFilesOutput{}, err
	}
	pending := []Node{root}
	for visited := 0; len(pending) > 0; visited++ {
		if visited == searchEntries || len(s.result.Matches) == s.limit {
			s.result.Truncated = true
			break
		}
		node := pending[0]
		pending = pending[1:]
		if node.Kind == "dir" {
			children, err := s.src.list(ctx, node.Path)
			if err != nil {
				return SearchFilesOutput{}, err
			}
			remaining := max(0, searchEntries-visited-1-len(pending))
			s.result.Truncated = s.result.Truncated || len(children) > remaining
			pending = append(pending, children[:min(remaining, len(children))]...)
			continue
		}
		if err := s.file(ctx, node); err != nil {
			return SearchFilesOutput{}, err
		}
	}
	return s.result, nil
}

func (s *textSearch) file(ctx context.Context, node Node) error {
	if s.pattern.MatchString(node.Path) {
		s.result.Matches = append(s.result.Matches, SearchMatch{Path: node.Path})
	}
	if node.SizeBytes <= 0 {
		return nil
	}
	if s.bytes == 0 || len(s.result.Matches) == s.limit {
		s.result.Truncated = true
		return nil
	}
	data, total, err := s.src.read(ctx, node.Path, 0, int64(min(s.bytes, searchFileBytes)))
	if err != nil {
		return err
	}
	s.bytes -= len(data)
	if int64(len(data)) < total {
		s.result.Truncated = true
		last := len(data) - 1
		for last > 0 && !utf8.RuneStart(data[last]) {
			last--
		}
		if last >= 0 && !utf8.FullRune(data[last:]) {
			data = data[:last]
		}
	}
	if !isText(data) {
		return nil
	}
	for i, line := range strings.Split(string(data), "\n") {
		match := s.pattern.FindStringIndex(line)
		if match == nil {
			continue
		}
		if len(s.result.Matches) == s.limit {
			s.result.Truncated = true
			break
		}
		excerpt := []rune(line[match[0]:])
		s.result.Matches = append(s.result.Matches, SearchMatch{Path: node.Path, Line: i + 1, Excerpt: string(excerpt[:min(excerptRunes, len(excerpt))])})
	}
	return nil
}

type fileSource struct {
	list func(ctx context.Context, rel string) ([]Node, error)
	read func(ctx context.Context, rel string, offset, limit int64) ([]byte, int64, error)
}

// stat finds rel in its parent's listing, which both Local and Cloud serve.
func (src fileSource) stat(ctx context.Context, rel string) (Node, error) {
	if rel == "" {
		return Node{Kind: "dir"}, nil
	}
	parent := path.Dir(rel)
	if parent == "." {
		parent = ""
	}
	nodes, err := src.list(ctx, parent)
	if err != nil {
		return Node{}, err
	}
	for _, node := range nodes {
		if node.Path == rel {
			return node, nil
		}
	}
	return Node{}, fmt.Errorf("%s: %w", rel, fs.ErrNotExist)
}

func (t *MCPTools) source(session storage.Session, selector, rel string) (fileSource, string, error) {
	clean, err := CleanPath(rel)
	if err != nil {
		return fileSource{}, "", err
	}
	id, err := t.project(session, strings.TrimSpace(selector))
	if err != nil {
		return fileSource{}, "", err
	}
	return fileSource{
		list: func(_ context.Context, rel string) ([]Node, error) {
			return t.Projects.ListFiles(id, rel)
		},
		read: func(_ context.Context, rel string, offset, limit int64) ([]byte, int64, error) {
			file, node, err := t.Projects.OpenFile(id, rel)
			if err != nil {
				return nil, 0, err
			}
			defer file.Close()
			data, err := io.ReadAll(io.NewSectionReader(file, offset, limit))
			return data, node.SizeBytes, err
		},
	}, clean, nil
}

func toolLimit(requested, maximum int) int {
	if requested == 0 {
		return maximum
	}
	return min(requested, maximum)
}

func isText(data []byte) bool {
	return utf8.Valid(data) && bytes.IndexByte(data, 0) < 0
}
