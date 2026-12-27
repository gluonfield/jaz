package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func atlasTools(t *testing.T, service *projects.Service, store *sqlitestore.Store) func(string, string, string) projects.AtlasView {
	t.Helper()
	server := mcp.NewServer(&mcp.Implementation{Name: "atlas-test", Version: "1"}, nil)
	(&projects.MCPTools{Projects: service, Sessions: store}).AddAtlas(server)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	return func(session, name, args string) projects.AtlasView {
		t.Helper()
		request := httptest.NewRequest("POST", "/", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"`+name+`","arguments":`+args+`}}`))
		request.Header.Set(mcpsession.HeaderName, session)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json, text/event-stream")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, request)
		var response struct {
			Result struct {
				View *projects.AtlasView `json:"structuredContent"`
			} `json:"result"`
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &response) != nil || response.Result.View == nil {
			t.Fatalf("%s: %s", name, w.Body)
		}
		return *response.Result.View
	}
}

func TestStandaloneAtlasToolStream(t *testing.T) {
	layout := runtimefiles.New(t.TempDir())
	store, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bus := sessionevents.New()
	service := projects.New(layout, store, bus)
	call := atlasTools(t, service, store)
	manager := acp.NewManager(store, acp.Config{Root: layout.Root, Workspace: layout.DefaultWorkspace, Agents: map[string]acp.AgentConfig{"fixture": {}}}, nil)
	defer manager.Close()
	manager.Projects = service
	srv := httptest.NewServer((&server.Server{Store: store, ACP: manager, Projects: service, AuthKey: "key", Routes: projectRoutes(service, nil, nil, nil)}).Handler())
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	cwd := t.TempDir()
	create := func() string {
		t.Helper()
		resp := open(t, ctx, "POST", srv.URL+"/v1/threads", fmt.Sprintf(`{"agent":"fixture","artifact_surface":"atlas","directory":%q}`, cwd))
		defer resp.Body.Close()
		var session storage.Session
		if resp.StatusCode != http.StatusCreated || json.NewDecoder(resp.Body).Decode(&session) != nil || session.ID == "" || session.SpaceID != "" {
			t.Fatalf("standalone Atlas creation: %d %+v", resp.StatusCode, session)
		}
		return session.ID
	}
	one, two := create(), create()
	resp := open(t, ctx, "GET", srv.URL+"/v1/threads/"+one+"/atlas/events", "")
	defer resp.Body.Close()
	reader := bufio.NewReader(resp.Body)
	if view := nextAtlas(t, reader); view.Seq != 0 || view.Root != filepath.ToSlash(cwd) {
		t.Fatalf("initial board: %+v", view)
	}
	call(one, "edit_atlas", `{"op":"init","nodes":[{"id":"a","rev":0,"title":"Plan","file":"plan.md"}]}`)
	if view := nextAtlas(t, reader); view.Seq != 1 || len(view.Nodes) != 1 || view.Nodes[0].File != "plan.md" {
		t.Fatalf("edit: %+v", view)
	}
	call(one, "atlas_presence", `{"node":"a","x":0.5,"y":0.5}`)
	if view := nextAtlas(t, reader); len(view.Nodes) != 0 || len(view.Cursors) != 1 || view.Cursors[0].ID != one {
		t.Fatalf("presence: %+v", view)
	}
	if view := call(two, "read_atlas", "{}"); view.Seq != 0 || len(view.Nodes)+len(view.Cursors) != 0 {
		t.Fatalf("shared cwd leaked state: %+v", view)
	}
	dir := filepath.Join(layout.Chats, one, "atlas")
	if _, err := os.Stat(filepath.Join(dir, "nodes", "a.json")); err != nil {
		t.Fatal(err)
	}
	log, err := os.ReadFile(filepath.Join(dir, "events.jsonl"))
	if err != nil || bytes.Count(log, []byte("\n")) != 1 {
		t.Fatalf("journal %s, %v", log, err)
	}
	reopen := atlasTools(t, projects.New(layout, store, bus), store)
	if view := reopen(one, "read_atlas", "{}"); view.Seq != 1 || len(view.Nodes) != 1 || view.Nodes[0].Title != "Plan" || len(view.Cursors) != 0 {
		t.Fatalf("reopened board: %+v", view)
	}
}

func nextAtlas(t *testing.T, reader *bufio.Reader) projects.AtlasView {
	t.Helper()
	frame := readFrame(t, reader)
	var view projects.AtlasView
	if frame.event != "atlas" || json.Unmarshal([]byte(frame.data), &view) != nil {
		t.Fatalf("unexpected event %+v", frame)
	}
	return view
}

func TestAtlasProjectToolStream(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bus := sessionevents.New()
	service := projects.New(runtimefiles.New(root), store, bus)
	create := func(in storage.CreateSession) string {
		thread, err := store.CreateSession(in)
		if err != nil {
			t.Fatal(err)
		}
		return thread.ID
	}
	bot := create(storage.CreateSession{SourceType: storage.SourceBot, Title: "Coordinator"})
	if err := store.SaveBot(storage.BotRecord{ThreadID: bot, WorkspaceID: storage.LocalWorkspaceID, Kind: "bot"}); err != nil {
		t.Fatal(err)
	}
	project, err := service.Create(t.Context(), projects.Project{Name: "Research", CoordinatorBotID: bot})
	if err != nil {
		t.Fatal(err)
	}
	parent := create(storage.CreateSession{SpaceID: project.ID})
	child := create(storage.CreateSession{ParentID: parent, Title: "Researcher"})
	call := atlasTools(t, service, store)
	call(bot, "edit_atlas", `{"op":"init","nodes":[{"id":"a","rev":0,"title":"Notes"}]}`)
	call(parent, "read_atlas", "{}")
	call(child, "edit_atlas", `{"op":"file","nodes":[{"id":"b","parent":"a","rev":0,"title":"Outline"}]}`)
	srv := overviewServer(t, store, cloudsync.New(store, nil), service, bus)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	resp := open(t, ctx, "GET", srv.URL+"/v1/spaces/"+project.ID+"/atlas/events?after_seq=1", "")
	defer resp.Body.Close()
	reader := bufio.NewReader(resp.Body)
	next := func() projects.AtlasView {
		t.Helper()
		view := nextAtlas(t, reader)
		if view.Seq != 2 {
			t.Fatalf("unexpected revision %+v", view)
		}
		return view
	}
	if view := next(); len(view.Nodes) != 1 || view.Nodes[0].ID != "b" {
		t.Fatalf("resume: %+v", view)
	}
	kinds := map[string]string{bot: "bot", parent: "thread", child: "child"}
	for i, session := range []string{bot, parent, child} {
		call(session, "atlas_presence", `{"node":"b","x":0.4,"y":0.7}`)
		view := next()
		if len(view.Nodes) != 0 || len(view.Cursors) != i+1 || !slices.ContainsFunc(view.Cursors, func(c projects.AtlasCursor) bool {
			return c.ID == session && c.Kind == kinds[session]
		}) {
			t.Fatalf("presence: %+v", view)
		}
	}
	for len(next().Cursors) > 0 {
	}
	dir, err := service.Dir(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	log, err := os.ReadFile(filepath.Join(dir, "atlas", "events.jsonl"))
	if err != nil || bytes.Contains(log, []byte(child)) || bytes.Count(log, []byte("\n")) != 2 {
		t.Fatalf("presence entered log: %s %v", log, err)
	}
	if err := service.Delete(project.ID); err != nil {
		t.Fatal(err)
	}
	if frame := readFrame(t, reader); frame.event != "closed" {
		t.Fatalf("deleted project kept streaming: %+v", frame)
	}
}
