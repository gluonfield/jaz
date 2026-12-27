//go:build browserintegration

package browsercontrol_test

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/atlas"
	atlasapi "github.com/gluonfield/jaz/backend/internal/httpapi/atlas"
	projectsapi "github.com/gluonfield/jaz/backend/internal/httpapi/projects"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	serverapi "github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func mountAtlasFixture(t *testing.T, mux *http.ServeMux, store *sqlitestore.Store, shell *serverapi.Server) {
	layout := runtimefiles.New(store.RootDir())
	service := projects.New(layout, store, shell.Events)
	boards := atlas.New(layout, shell.Events)
	project, err := service.Create(t.Context(), projects.Project{Name: "Jaz"})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	thread, err := store.CreateSession(storage.CreateSession{Slug: "atlas-view", Title: "Editor", SpaceID: project.ID, RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Agent: "codex", Cwd: dir, ArtifactSurface: "atlas"}})
	if err != nil {
		t.Fatal(err)
	}
	thread.Status = storage.StatusRunning
	if err := store.SaveSession(thread); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "reader.md"), []byte("# Reading documents\n\nOpen a linked document directly from Atlas."), 0o600); err != nil {
		t.Fatal(err)
	}
	chart := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 91 60"><path d="M5 50L40 30L60 34L86 8" stroke="teal" fill="none"/></svg>`
	if err := os.WriteFile(filepath.Join(dir, "chart.svg"), []byte(chart), 0o600); err != nil {
		t.Fatal(err)
	}
	board, err := boards.Board(thread)
	if err != nil {
		t.Fatal(err)
	}
	_, err = board.Update(atlas.Edit{Topic: "Jaz", Op: "init", Nodes: []atlas.Node{
		{ID: "desktop", Title: "Desktop/Web", Description: "Threads and the reader", Icon: "desktop", Label: "2 sections"},
		{ID: "cloud", Order: 1, Title: "Cloud", Description: "Workspaces and tasks", Icon: "cloud", Label: "4 regions"},
		{ID: "harness", Order: 2, Title: "Harness", Description: "Tools and agent turns", Image: "chart.svg", Label: "12 ms", Metric: []atlas.Reading{{Date: "2026-01-01", Value: 8}, {Date: "2026-01-02", Value: 20}, {Date: "2026-01-03", Value: 12}}},
		{ID: "phone", Order: 3, Title: "Mobile", Description: "Reading on a phone", Icon: "mobile"},
		{ID: "plugins", Order: 4, Title: "Plugins", Description: "Tools and skills", Icon: "plugins"},
		{ID: "releases", Order: 5, Title: "Releases", Description: "Shipping desktop builds", Icon: "releases"},
		{ID: "specs", Order: 6, Title: "Specs", Description: "Finding files and bundles", Icon: "specs"},
		{ID: "reader", Title: "Reader", Parent: "desktop", Description: "Reading linked documents", File: "reader.md"},
		{ID: "threads", Title: "Threads", Parent: "desktop", Description: "Conversation history"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	tools := mcp.NewServer(&mcp.Implementation{Name: "atlas", Version: "1"}, nil)
	boards.AddTo(tools, store)
	rpc := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return tools }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	mux.HandleFunc("POST /mcp/atlas/{thread}", func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set(mcpsession.HeaderName, r.PathValue("thread"))
		rpc.ServeHTTP(w, r)
	})
	handler := projectsapi.NewHandler(service, nil, func() string { return storage.LocalWorkspaceID })
	mux.HandleFunc("GET /v1/spaces", handler.List)
	shell.ThreadRoutes = serverapi.ThreadRoutes{{Pattern: "GET /v1/threads/{id}/atlas/events", Handle: atlasapi.Handler{Service: boards}.Events}}
	mux.HandleFunc("POST /atlas-plan/{status}", func(w http.ResponseWriter, r *http.Request) {
		entries := []sessionevents.PlanEntry{
			{Content: "Compare response times", Status: "completed"},
			{Content: "Check the latency trend", Status: r.PathValue("status")},
		}
		events := []sessionevents.Event{{SessionID: thread.ID, At: time.Now(), Type: "plan_update", Plan: &sessionevents.PlanEvent{Plan: entries}}}
		if err := store.AppendSessionEvents(thread.ID, events...); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		shell.Events.Publish(events[0])
		w.WriteHeader(http.StatusNoContent)
	})
	manager := acp.NewManager(store, acp.Config{Root: layout.Root, Workspace: layout.DefaultWorkspace, Agents: map[string]acp.AgentConfig{"fixture": {}}}, nil)
	manager.Projects = service
	t.Cleanup(manager.Close)
	mux.Handle("POST /v1/threads", (&serverapi.Server{Store: store, ACP: manager, Projects: service}).Handler())
	mux.Handle("/v1/threads/", shell.Handler())
}
