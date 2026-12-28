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
	"github.com/gluonfield/jaz/backend/internal/atlas"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func atlasTools(t *testing.T, service *atlas.Service, store *sqlitestore.Store) func(string, string, string) atlas.View {
	t.Helper()
	server := mcp.NewServer(&mcp.Implementation{Name: "atlas-test", Version: "1"}, nil)
	service.AddTo(server, store)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	return func(session, name, args string) atlas.View {
		t.Helper()
		request := httptest.NewRequest("POST", "/", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"`+name+`","arguments":`+args+`}}`))
		request.Header.Set(mcpsession.HeaderName, session)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json, text/event-stream")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, request)
		var response struct {
			Result struct {
				View *atlas.View `json:"structuredContent"`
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
	service := atlas.New(layout, bus)
	local := projects.New(layout, store, bus)
	call := atlasTools(t, service, store)
	manager := acp.NewManager(store, acp.Config{Root: layout.Root, Workspace: layout.DefaultWorkspace, Agents: map[string]acp.AgentConfig{"fixture": {}}}, nil)
	defer manager.Close()
	manager.Projects = local
	srv := httptest.NewServer((&server.Server{Store: store, ACP: manager, Projects: local, AuthKey: "key", ThreadRoutes: NewThreadRoutes(nil, nil, service)}).Handler())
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
	if view := nextAtlas(t, reader); view.Seq != 0 || len(view.Topics) != 0 || view.Root != filepath.ToSlash(cwd) {
		t.Fatalf("initial board: %+v", view)
	}
	session, err := store.LoadSession(one)
	if err != nil {
		t.Fatal(err)
	}
	session.Status = storage.StatusRunning
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	const initial = `{"op":"init","nodes":[{"id":"a","rev":0,"title":"Plan","file":"plan.md"}],"child":"trend_check"}`
	call(one, "edit_atlas", initial)
	if view := nextAtlas(t, reader); view.Topic != "Overview" || !slices.Equal(view.Topics, []string{"Overview"}) || view.Seq != 1 || len(view.Nodes) != 1 || view.Nodes[0].File != "plan.md" {
		t.Fatalf("edit: %+v", view)
	} else if len(view.Cursors) != 1 || view.Cursors[0].Kind != "child" || view.Cursors[0].Name != "trend_check" || view.Cursors[0].Node != "a" {
		t.Fatalf("missing editor: %+v", view.Cursors)
	}
	call(one, "atlas_presence", `{"node":"a","x":0.5,"y":0.5}`)
	if view := nextAtlas(t, reader); len(view.Nodes) != 0 || len(view.Cursors) != 2 || view.Cursors[0].ID != one {
		t.Fatalf("presence: %+v", view)
	}
	if view := call(two, "read_atlas", "{}"); view.Seq != 0 || len(view.Nodes)+len(view.Cursors) != 0 {
		t.Fatalf("shared cwd leaked state: %+v", view)
	}
	service.TurnEnded(one)
	if view := nextAtlas(t, reader); len(view.Cursors) != 0 || view.Seq != 1 || len(view.Nodes) != 0 {
		t.Fatalf("turn end: %+v", view)
	}
	call(one, "edit_atlas", initial)
	if view := call(one, "read_atlas", "{}"); len(view.Cursors) != 0 {
		t.Fatalf("retry revived editor: %+v", view.Cursors)
	}
	dir := filepath.Join(layout.Atlases, one)
	if _, err := os.Stat(filepath.Join(dir, "topics", "1", "nodes", "a.json")); err != nil {
		t.Fatal(err)
	}
	log, err := os.ReadFile(filepath.Join(dir, "events.jsonl"))
	if err != nil || bytes.Count(log, []byte("\n")) != 1 || bytes.Contains(log, []byte("trend_check")) {
		t.Fatalf("journal %s, %v", log, err)
	}
	reopen := atlasTools(t, atlas.New(layout, bus), store)
	reopen(one, "edit_atlas", initial)
	if view := reopen(one, "read_atlas", "{}"); view.Seq != 1 || len(view.Nodes) != 1 || view.Nodes[0].Title != "Plan" || len(view.Cursors) != 0 {
		t.Fatalf("reopened board: %+v", view)
	}
}

func nextAtlas(t *testing.T, reader *bufio.Reader) atlas.View {
	t.Helper()
	frame := readFrame(t, reader)
	var view atlas.View
	if frame.event != "atlas_topic" || json.Unmarshal([]byte(frame.data), &view) != nil {
		t.Fatalf("unexpected event %+v", frame)
	}
	return view
}

func TestAtlasTopicsSurviveProjectChanges(t *testing.T) {
	layout := runtimefiles.New(t.TempDir())
	store, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bus := sessionevents.New()
	local := projects.New(layout, store, bus)
	project, err := local.Create(t.Context(), projects.Project{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	create := func() string {
		t.Helper()
		session, err := store.CreateSession(storage.CreateSession{SpaceID: project.ID, RuntimeRef: &storage.RuntimeRef{ArtifactSurface: "atlas"}})
		if err != nil {
			t.Fatal(err)
		}
		return session.ID
	}
	one, two := create(), create()
	boards := atlas.New(layout, bus)
	call := atlasTools(t, boards, store)
	srv := httptest.NewServer((&server.Server{Store: store, AuthKey: "key", Routes: projectRoutes(local, nil, nil, nil), ThreadRoutes: NewThreadRoutes(nil, nil, boards)}).Handler())
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	events := srv.URL + "/v1/threads/" + one + "/atlas/events"
	call(one, "edit_atlas", `{"topic":"Decisions","op":"start","nodes":[{"id":"a","rev":0,"title":"Launch"}]}`)
	resp := open(t, ctx, "GET", events+"?after_seq=1", "")
	defer resp.Body.Close()
	reader := bufio.NewReader(resp.Body)
	if v := nextAtlas(t, reader); v.Topic != "Decisions" || len(v.Topics) != 1 || len(v.Nodes) != 0 || v.Seq != 1 {
		t.Fatalf("resume: %+v", v)
	}
	call(one, "edit_atlas", `{"topic":"Cost / unit","op":"start","nodes":[{"id":"a","rev":0,"title":"Cost","html":"<b>£2.41 per unit</b>"}]}`)
	if v := nextAtlas(t, reader); !slices.Equal(v.Topics, []string{"Decisions", "Cost / unit"}) || v.Topic != "Decisions" || len(v.Nodes) != 0 || v.Seq != 1 {
		t.Fatalf("topic list update: %+v", v)
	}
	if v := call(two, "read_atlas", "{}"); len(v.Topics) != 0 || len(v.Nodes) != 0 {
		t.Fatalf("thread shared a board: %+v", v)
	}
	if session, err := store.LoadSession(one); err != nil || session.SpaceID != project.ID {
		t.Fatalf("thread placement changed: %+v, %v", session, err)
	}
	if err := local.Delete(project.ID); err != nil {
		t.Fatal(err)
	}
	call(one, "edit_atlas", `{"op":"decision","nodes":[{"id":"a","rev":1,"title":"Defer launch"}]}`)
	if v := nextAtlas(t, reader); v.Seq != 2 || len(v.Nodes) != 1 || v.Nodes[0].Title != "Defer launch" {
		t.Fatalf("lost topic after project deletion: %+v", v)
	}
	selected := open(t, ctx, "GET", events+"?topic=Cost+%2F+unit", "")
	defer selected.Body.Close()
	other := bufio.NewReader(selected.Body)
	if v := nextAtlas(t, other); v.Topic != "Cost / unit" || v.Seq != 1 || len(v.Nodes) != 1 || v.Nodes[0].Title != "Cost" {
		t.Fatalf("selected topic: %+v", v)
	}
	call(one, "atlas_presence", `{"topic":"Cost / unit","child":"Analyst","node":"a","x":0.4,"y":0.7}`)
	if v := nextAtlas(t, other); len(v.Cursors) != 1 || v.Cursors[0].Kind != "child" || v.Cursors[0].Name != "Analyst" || len(v.Nodes) != 0 {
		t.Fatalf("child presence: %+v", v)
	}
	if v := call(one, "read_atlas", `{"topic":"Decisions"}`); len(v.Cursors) != 0 {
		t.Fatalf("cursor crossed topics: %+v", v)
	}
	call(one, "atlas_presence", `{"topic":"Decisions","child":"Analyst","node":"a","x":0.6,"y":0.3}`)
	if v := call(one, "read_atlas", `{"topic":"Cost / unit"}`); len(v.Cursors) != 1 || v.Cursors[0].X != 0.4 {
		t.Fatalf("pointer in a second topic displaced the first: %+v", v)
	}
	if v := nextAtlas(t, other); len(v.Cursors) != 0 || v.Seq != 1 {
		t.Fatalf("expired cursor: %+v", v)
	}
	reopen := atlasTools(t, atlas.New(layout, bus), store)
	if v := reopen(one, "read_atlas", `{"topic":"Cost / unit"}`); v.Seq != 1 || len(v.Nodes) != 1 || v.Nodes[0].HTML != "<b>£2.41 per unit</b>" || len(v.Cursors) != 0 {
		t.Fatalf("reopen: %+v", v)
	}
	for path, status := range map[string]int{
		events + "?topic=Missing":                              http.StatusNotFound,
		events + "?after_seq=-1":                               http.StatusBadRequest,
		srv.URL + "/v1/spaces/" + project.ID + "/atlas/events": http.StatusNotFound,
	} {
		res := open(t, ctx, "GET", path, "")
		res.Body.Close()
		if res.StatusCode != status {
			t.Errorf("%s: got %d, want %d", path, res.StatusCode, status)
		}
	}
}
