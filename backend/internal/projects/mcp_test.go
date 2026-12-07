package projects

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func toolRequest(sessionID string) *mcp.CallToolRequest {
	header := http.Header{}
	header.Set(mcpsession.HeaderName, sessionID)
	return &mcp.CallToolRequest{Extra: &mcp.RequestExtra{Header: header}}
}

func TestProjectFileToolsReadTheChatsProject(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	service := New(runtimefiles.New(root), store, sessionevents.New())
	project, err := service.Create(t.Context(), Project{Name: "Pumps"})
	if err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("a", readLimit-1) + "é" + "tail"
	for path, body := range map[string]string{"specs/pump.md": "Model P-40\nFlow rate 40 l/s", "long.txt": long, "photo.bin": "\x00\x01"} {
		if _, err := service.PutFile(project.ID, path, strings.NewReader(body)); err != nil {
			t.Fatal(err)
		}
	}
	parent, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetThreadSpace(parent.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	child, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, ParentID: parent.ID, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	loose, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	tools := &MCPTools{Projects: service, Sessions: store}
	tools.AddTo(mcp.NewServer(&mcp.Implementation{Name: "test"}, nil))

	_, listed, err := projectTool(tools, listFilesTool, tools.list)(ctx, toolRequest(child.ID), ListFilesInput{Limit: 1})
	if err != nil || len(listed.Entries) != 1 || listed.Entries[0].Path != "specs" || listed.NextOffset != 1 {
		t.Fatalf("subagent listing = %+v %v", listed, err)
	}
	_, first, err := projectTool(tools, readFileTool, tools.read)(ctx, toolRequest(parent.ID), ReadFileInput{Path: "long.txt"})
	if err != nil || first.NextOffset == nil || *first.NextOffset != readLimit+1 || first.SizeBytes != int64(len(long)) || !strings.HasSuffix(first.Content, "é") {
		t.Fatalf("first page = %d bytes, next %v, size %d, %v", len(first.Content), first.NextOffset, first.SizeBytes, err)
	}
	_, rest, err := projectTool(tools, readFileTool, tools.read)(ctx, toolRequest(parent.ID), ReadFileInput{Path: "long.txt", Offset: *first.NextOffset})
	if err != nil || rest.Content != "tail" || rest.NextOffset != nil {
		t.Fatalf("second page = %+v %v", rest, err)
	}
	if _, _, err := projectTool(tools, readFileTool, tools.read)(ctx, toolRequest(parent.ID), ReadFileInput{Path: "photo.bin"}); !errors.Is(err, ErrNotText) {
		t.Fatalf("binary read = %v", err)
	}
	_, found, err := projectTool(tools, searchFilesTool, tools.search)(ctx, toolRequest(parent.ID), SearchFilesInput{Query: "RATE 40"})
	if err != nil || len(found.Matches) != 1 || found.Matches[0] != (SearchMatch{Path: "specs/pump.md", Line: 2, Excerpt: "rate 40 l/s"}) {
		t.Fatalf("search = %+v %v", found, err)
	}
	_, named, err := projectTool(tools, searchFilesTool, tools.search)(ctx, toolRequest(parent.ID), SearchFilesInput{Query: "pump", Path: "specs/pump.md"})
	if err != nil || len(named.Matches) != 1 || named.Matches[0] != (SearchMatch{Path: "specs/pump.md"}) {
		t.Fatalf("file search = %+v %v", named, err)
	}
	if _, _, err := projectTool(tools, listFilesTool, tools.list)(ctx, toolRequest(loose.ID), ListFilesInput{}); err == nil {
		t.Fatal("listed files for a chat outside any project")
	}
}

func TestBotCanDiscoverAndReadOtherLocalProjects(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	service := New(runtimefiles.New(root), store, sessionevents.New())
	bot, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, SourceType: storage.SourceBot, WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SaveBot(storage.BotRecord{ThreadID: bot.ID, WorkspaceID: storage.LocalWorkspaceID, Kind: "bot"}); err != nil {
		t.Fatal(err)
	}
	create := func(project Project, body string) Project {
		t.Helper()
		project, err := service.Create(t.Context(), project)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := service.PutFile(project.ID, "brief.md", strings.NewReader(body)); err != nil {
			t.Fatal(err)
		}
		return project
	}
	current := create(Project{Name: "Pumps", CoordinatorBotID: bot.ID}, "Current project")
	other := create(Project{Name: "Valves", Archived: true}, "Other project")
	server := mcp.NewServer(&mcp.Implementation{Name: "project-test"}, nil)
	(&MCPTools{Projects: service, Sessions: store}).AddTo(server)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true})
	call := func(name string, args map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": "tools/call",
			"params": map[string]any{"name": name, "arguments": args},
		})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(raw))
		req.Header.Set(mcpsession.HeaderName, bot.ID)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		return out
	}
	check := func(name string, args map[string]any, want ...string) {
		t.Helper()
		out := call(name, args)
		for _, part := range want {
			if out.Code != http.StatusOK || !strings.Contains(out.Body.String(), part) {
				t.Fatalf("%s %v = %d %s, missing %q", name, args, out.Code, out.Body, part)
			}
		}
	}
	check(listProjectsTool, map[string]any{}, current.ID, other.ID, "Valves")
	check(readFileTool, map[string]any{"path": "brief.md"}, "Current project")
	check(readFileTool, map[string]any{"path": "brief.md", "project": other.Name}, "Other project")
	check(listFilesTool, map[string]any{"project": other.ID}, "brief.md")
	check(searchFilesTool, map[string]any{"project": other.ID, "query": "OTHER"}, "Other project")
	create(Project{Name: other.Name}, "Duplicate")
	check(readFileTool, map[string]any{"path": "brief.md", "project": other.Name}, "project name is ambiguous")
	check(readFileTool, map[string]any{"path": "brief.md", "project": other.ID}, "Other project")
}

type cloudFiles struct {
	session storage.Session
	bound   bool
	call    json.RawMessage
	legacy  bool
	reads   int
}

func (c *cloudFiles) CallMCP(_ context.Context, session storage.Session, body json.RawMessage, bindThread bool) (json.RawMessage, int, error) {
	c.session, c.bound, c.call = session, bindThread, body
	var call struct {
		Method string `json:"method"`
		Params struct {
			Name string `json:"name"`
		} `json:"params"`
	}
	if err := json.Unmarshal(body, &call); err != nil {
		return nil, 0, err
	}
	if call.Method == "tools/list" {
		tools := `[{"name":"list_projects"}]`
		if c.legacy {
			tools = `[{"name":"read_project_file"}]`
		}
		return json.RawMessage(`{"jsonrpc":"2.0","id":1,"result":{"tools":` + tools + `}}`), http.StatusOK, nil
	}
	var result string
	switch call.Params.Name {
	case listProjectsTool:
		result = `{"projects":[{"id":"space-1","name":"Pumps"}]}`
	case readFileTool:
		c.reads++
		result = `{"path":"brief.md","content":"Cloud brief","size_bytes":11}`
	case canvasTool:
		result = `{"ok":true,"space_id":"space-1","title":"Pumps","summary":"","revision":4,"updated_at":"2026-12-01T10:00:00Z"}`
	default:
		return nil, 0, errors.New("unexpected tool")
	}
	raw := `{"jsonrpc":"2.0","id":1,"result":{"content":[],"structuredContent":` + result + `}}`
	return json.RawMessage(raw), http.StatusOK, nil
}

func TestProjectFileToolsReadCloudProjectsFromCloud(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	runner, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, WorkspaceID: "ws-cloud"})
	if err != nil {
		t.Fatal(err)
	}
	cloud := &cloudFiles{}
	tools := &MCPTools{Projects: New(runtimefiles.New(root), store, sessionevents.New()), Sessions: store, Cloud: cloud}
	ctx, req := t.Context(), toolRequest(runner.ID)
	_, projects, err := projectTool(tools, listProjectsTool, tools.listProjects)(ctx, req, struct{}{})
	if err != nil || !slices.Equal(projects.Projects, []projectRef{{ID: "space-1", Name: "Pumps"}}) {
		t.Fatalf("cloud project list = %+v, %v", projects, err)
	}
	_, out, err := projectTool(tools, readFileTool, tools.read)(ctx, req, ReadFileInput{Path: "brief.md", projectSelection: projectSelection{Project: "Pumps"}})
	if err != nil || out.Content != "Cloud brief" || out.SizeBytes != 11 || out.NextOffset != nil || cloud.session.WorkspaceID != "ws-cloud" || !cloud.bound || !strings.Contains(string(cloud.call), `"project":"Pumps"`) {
		t.Fatalf("cloud read = %+v %v via %+v", out, err, cloud)
	}
	cloud.legacy = true
	_, _, err = projectTool(tools, readFileTool, tools.read)(ctx, req, ReadFileInput{Path: "brief.md", projectSelection: projectSelection{Project: "Pumps"}})
	if err == nil || !strings.Contains(err.Error(), "does not support explicit project selection") || cloud.reads != 1 {
		t.Fatalf("legacy Cloud explicit read = %v, backend reads = %d", err, cloud.reads)
	}
	_, out, err = projectTool(tools, readFileTool, tools.read)(ctx, req, ReadFileInput{Path: "brief.md"})
	if err != nil || out.Content != "Cloud brief" || cloud.reads != 2 {
		t.Fatalf("legacy Cloud default read = %+v, %v", out, err)
	}
	_, canvas, err := projectTool(tools, canvasTool, tools.updateCanvas)(context.Background(), toolRequest(runner.ID), CanvasUpdate{HTML: "<p>ok</p>", Title: "Pumps"})
	if err != nil || canvas.Revision != 4 || canvas.SpaceID != "space-1" || cloud.session.ID != runner.ID {
		t.Fatalf("cloud canvas = %+v %v via %s", canvas, err, cloud.session.ID)
	}
	var call struct {
		Method string `json:"method"`
		Params struct {
			Name      string       `json:"name"`
			Arguments CanvasUpdate `json:"arguments"`
		} `json:"params"`
	}
	if err := json.Unmarshal(cloud.call, &call); err != nil || call.Method != "tools/call" || call.Params.Name != canvasTool || call.Params.Arguments.HTML != "<p>ok</p>" {
		t.Fatalf("cloud call = %s, %v", cloud.call, err)
	}
}

func TestStatusCanvasToolWritesTheProjectTheChatWorksIn(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	service := New(runtimefiles.New(root), store, sessionevents.New())
	thread := func(in storage.CreateSession) storage.Session {
		in.Runtime, in.WorkspaceID = storage.RuntimeACP, storage.LocalWorkspaceID
		session, err := store.CreateSession(in)
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	bot := thread(storage.CreateSession{})
	if err := store.SaveBot(storage.BotRecord{ThreadID: bot.ID, WorkspaceID: storage.LocalWorkspaceID, Kind: "bot"}); err != nil {
		t.Fatal(err)
	}
	project, err := service.Create(t.Context(), Project{Name: "Pumps", CoordinatorBotID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	worker := thread(storage.CreateSession{SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	loose := thread(storage.CreateSession{})
	tools := &MCPTools{Projects: service, Sessions: store}

	_, first, err := projectTool(tools, canvasTool, tools.updateCanvas)(ctx, toolRequest(bot.ID), CanvasUpdate{HTML: "<p>coordinating</p>", Summary: "Two pumps quoted"})
	if err != nil || !first.OK || first.SpaceID != project.ID || first.Revision != 1 || first.Summary != "Two pumps quoted" {
		t.Fatalf("coordinator canvas = %+v, %v", first, err)
	}
	stale := int64(0)
	if _, _, err := projectTool(tools, canvasTool, tools.updateCanvas)(ctx, toolRequest(worker.ID), CanvasUpdate{HTML: "<p>late</p>", ExpectedRevision: &stale}); err == nil || err.Error() != "version conflict" {
		t.Fatalf("stale worker canvas = %v", err)
	}
	_, second, err := projectTool(tools, canvasTool, tools.updateCanvas)(ctx, toolRequest(worker.ID), CanvasUpdate{HTML: "<p>worker</p>", ExpectedRevision: &first.Revision})
	if err != nil || second.Revision != 2 {
		t.Fatalf("worker canvas = %+v, %v", second, err)
	}
	if canvas, err := service.Canvas(project.ID); err != nil || canvas.HTML != "<p>worker</p>" {
		t.Fatalf("stored canvas = %+v, %v", canvas, err)
	}
	if _, _, err := projectTool(tools, canvasTool, tools.updateCanvas)(ctx, toolRequest(loose.ID), CanvasUpdate{HTML: "<p/>"}); err == nil || err.Error() != "this chat is not in a project" {
		t.Fatalf("loose chat canvas = %v", err)
	}
}
