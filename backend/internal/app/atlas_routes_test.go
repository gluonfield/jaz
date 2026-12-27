package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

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
	server := mcp.NewServer(&mcp.Implementation{Name: "atlas-test", Version: "1"}, nil)
	(&projects.MCPTools{Projects: service, Sessions: store}).AddAtlas(server)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	call := func(session, name, args string) {
		t.Helper()
		request := httptest.NewRequest("POST", "/", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"`+name+`","arguments":`+args+`}}`))
		request.Header.Set(mcpsession.HeaderName, session)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json, text/event-stream")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, request)
		if w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte("structuredContent")) || bytes.Contains(w.Body.Bytes(), []byte(`"isError":true`)) {
			t.Fatalf("%s: %s", name, w.Body)
		}
	}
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
		frame := readFrame(t, reader)
		var view projects.AtlasView
		if frame.event != "atlas" || json.Unmarshal([]byte(frame.data), &view) != nil || view.Seq != 2 {
			t.Fatalf("unexpected event %+v", frame)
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
