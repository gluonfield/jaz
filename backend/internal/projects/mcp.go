package projects

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/wins/jaz/backend/internal/mcpsession"
	"github.com/wins/jaz/backend/internal/storage"
)

const (
	maxReadBytes       = 256 << 10
	maxSearchFiles     = 500
	maxSearchFileBytes = 1 << 20
	maxSearchMatches   = 100
	maxMatchText       = 300
)

// CloudFiles reads the files of a Jaz Cloud project in a Cloud workspace.
type CloudFiles interface {
	ListSpaceFiles(ctx context.Context, workspace, spaceID, path string) ([]Node, error)
	ReadSpaceFile(ctx context.Context, workspace, spaceID, path string, offset, limit int64) ([]byte, error)
}

type SessionLoader interface {
	LoadSession(id string) (storage.Session, error)
}

// MCPTools gives a chat's agent its project's files on demand, so they never
// enter the prompt.
type MCPTools struct {
	Projects *Service
	Sessions SessionLoader
	Cloud    CloudFiles
}

type ListFilesInput struct {
	ProjectID string `json:"project_id,omitempty" jsonschema:"Project to use; defaults to this chat's project"`
	Path      string `json:"path,omitempty" jsonschema:"Folder inside the project; empty for the top level"`
}

type ListFilesOutput struct {
	Path    string `json:"path"`
	Dir     string `json:"dir,omitempty" jsonschema:"Absolute folder of a Local project's files on this machine"`
	Entries []Node `json:"entries"`
}

type ReadFileInput struct {
	ProjectID string `json:"project_id,omitempty" jsonschema:"Project to use; defaults to this chat's project"`
	Path      string `json:"path" jsonschema:"File path inside the project"`
	Offset    int64  `json:"offset,omitempty" jsonschema:"Byte offset to continue a long file from next_offset"`
}

type ReadFileOutput struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	NextOffset int64  `json:"next_offset,omitempty" jsonschema:"Set when the file continues; pass it as offset"`
}

type SearchFilesInput struct {
	ProjectID string `json:"project_id,omitempty" jsonschema:"Project to use; defaults to this chat's project"`
	Query     string `json:"query" jsonschema:"Text to find in file names and text file contents, case-insensitive"`
	Path      string `json:"path,omitempty" jsonschema:"Folder to search; empty for the whole project"`
}

type SearchMatch struct {
	Path string `json:"path"`
	Line int    `json:"line,omitempty"`
	Text string `json:"text,omitempty"`
}

type SearchFilesOutput struct {
	Matches   []SearchMatch `json:"matches"`
	Truncated bool          `json:"truncated,omitempty"`
}

func (t *MCPTools) AddTo(server *mcp.Server) {
	mcp.AddTool(server, &mcp.Tool{
		Name:        "list_project_files",
		Description: "List files and folders in this chat's Jaz project, or in project_id.",
	}, t.list)
	mcp.AddTool(server, &mcp.Tool{
		Name:        "read_project_file",
		Description: "Read a text file from this chat's Jaz project, or from project_id. Long files continue from next_offset.",
	}, t.read)
	mcp.AddTool(server, &mcp.Tool{
		Name:        "search_project_files",
		Description: "Find text in the names and contents of this chat's Jaz project files, or project_id's. Returns matching paths and lines to read with read_project_file.",
	}, t.search)
}

func (t *MCPTools) list(ctx context.Context, req *mcp.CallToolRequest, in ListFilesInput) (*mcp.CallToolResult, ListFilesOutput, error) {
	src, err := t.source(req, in.ProjectID)
	if err != nil {
		return nil, ListFilesOutput{}, err
	}
	clean, err := CleanPath(in.Path)
	if err != nil {
		return nil, ListFilesOutput{}, err
	}
	entries, err := src.list(ctx, clean)
	return nil, ListFilesOutput{Path: clean, Dir: src.dir, Entries: entries}, err
}

func (t *MCPTools) read(ctx context.Context, req *mcp.CallToolRequest, in ReadFileInput) (*mcp.CallToolResult, ReadFileOutput, error) {
	src, err := t.source(req, in.ProjectID)
	if err != nil {
		return nil, ReadFileOutput{}, err
	}
	clean, err := CleanPath(in.Path)
	if err != nil {
		return nil, ReadFileOutput{}, err
	}
	offset := max(in.Offset, 0)
	data, err := src.read(ctx, clean, offset, maxReadBytes+1)
	if err != nil {
		return nil, ReadFileOutput{}, err
	}
	if binary(data) {
		return nil, ReadFileOutput{}, errors.New("this is not a text file")
	}
	out := ReadFileOutput{Path: clean}
	if len(data) > maxReadBytes {
		data = data[:maxReadBytes]
		for len(data) > 0 && !utf8.Valid(data) {
			data = data[:len(data)-1]
		}
		out.NextOffset = offset + int64(len(data))
	}
	out.Content = string(data)
	return nil, out, nil
}

func (t *MCPTools) search(ctx context.Context, req *mcp.CallToolRequest, in SearchFilesInput) (*mcp.CallToolResult, SearchFilesOutput, error) {
	query := strings.ToLower(strings.TrimSpace(in.Query))
	if query == "" {
		return nil, SearchFilesOutput{}, errors.New("query is required")
	}
	src, err := t.source(req, in.ProjectID)
	if err != nil {
		return nil, SearchFilesOutput{}, err
	}
	clean, err := CleanPath(in.Path)
	if err != nil {
		return nil, SearchFilesOutput{}, err
	}
	out, err := searchFiles(ctx, src, clean, query)
	return nil, out, err
}

func searchFiles(ctx context.Context, src fileSource, root, query string) (SearchFilesOutput, error) {
	out := SearchFilesOutput{Matches: []SearchMatch{}}
	queue := []string{root}
	files := 0
	for len(queue) > 0 {
		entries, err := src.list(ctx, queue[0])
		if err != nil {
			return out, err
		}
		queue = queue[1:]
		for _, entry := range entries {
			if entry.Kind == "dir" {
				if entry.Name != ".git" && entry.Name != "node_modules" {
					queue = append(queue, entry.Path)
				}
				continue
			}
			if files == maxSearchFiles || len(out.Matches) >= maxSearchMatches {
				out.Truncated = true
				return out, nil
			}
			files++
			if strings.Contains(strings.ToLower(entry.Path), query) {
				out.Matches = append(out.Matches, SearchMatch{Path: entry.Path})
			}
			if entry.SizeBytes > maxSearchFileBytes {
				continue
			}
			data, err := src.read(ctx, entry.Path, 0, maxSearchFileBytes)
			if err != nil {
				return out, err
			}
			if binary(data) {
				continue
			}
			for i, line := range strings.Split(string(data), "\n") {
				if strings.Contains(strings.ToLower(line), query) {
					out.Matches = append(out.Matches, SearchMatch{Path: entry.Path, Line: i + 1, Text: clip(strings.TrimSpace(line))})
				}
			}
		}
	}
	if len(out.Matches) > maxSearchMatches {
		out.Matches = out.Matches[:maxSearchMatches]
		out.Truncated = true
	}
	return out, nil
}

type fileSource struct {
	dir  string
	list func(ctx context.Context, rel string) ([]Node, error)
	read func(ctx context.Context, rel string, offset, limit int64) ([]byte, error)
}

func (t *MCPTools) source(req *mcp.CallToolRequest, projectID string) (fileSource, error) {
	session, err := t.Sessions.LoadSession(mcpsession.SessionID(req))
	if err != nil {
		return fileSource{}, errors.New("project files are available inside a Jaz chat")
	}
	if projectID == "" {
		projectID = session.SpaceID
	}
	if projectID == "" && session.ParentID != "" {
		if parent, err := t.Sessions.LoadSession(session.ParentID); err == nil {
			projectID = parent.SpaceID
		}
	}
	if projectID == "" {
		return fileSource{}, errors.New("this chat is not in a project; pass project_id")
	}
	if session.WorkspaceID != "" && session.WorkspaceID != storage.LocalWorkspaceID {
		if t.Cloud == nil {
			return fileSource{}, errors.New("Cloud project files are unavailable")
		}
		return fileSource{
			list: func(ctx context.Context, rel string) ([]Node, error) {
				return t.Cloud.ListSpaceFiles(ctx, session.WorkspaceID, projectID, rel)
			},
			read: func(ctx context.Context, rel string, offset, limit int64) ([]byte, error) {
				return t.Cloud.ReadSpaceFile(ctx, session.WorkspaceID, projectID, rel, offset, limit)
			},
		}, nil
	}
	dir, err := t.Projects.FilesDir(projectID)
	if err != nil {
		return fileSource{}, err
	}
	return fileSource{
		dir: dir,
		list: func(_ context.Context, rel string) ([]Node, error) {
			return t.Projects.ListFiles(projectID, rel)
		},
		read: func(_ context.Context, rel string, offset, limit int64) ([]byte, error) {
			file, _, err := t.Projects.OpenFile(projectID, rel)
			if err != nil {
				return nil, err
			}
			defer file.Close()
			if _, err := file.Seek(offset, io.SeekStart); err != nil {
				return nil, err
			}
			return io.ReadAll(io.LimitReader(file, limit))
		},
	}, nil
}

func binary(data []byte) bool {
	return bytes.IndexByte(data, 0) >= 0
}

func clip(text string) string {
	if len(text) <= maxMatchText {
		return text
	}
	text = text[:maxMatchText]
	for len(text) > 0 && !utf8.ValidString(text) {
		text = text[:len(text)-1]
	}
	return text + "…"
}
