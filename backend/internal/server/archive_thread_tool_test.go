package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestArchiveThreadTool(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	workspace, _, worktree, store, target := managedWorktreeSession(t, "finished-work", storage.RuntimeACP)
	if err := gitinfo.CommitAll(t.Context(), worktree, "save"); err != nil {
		t.Fatal(err)
	}
	create := func(input storage.CreateSession) storage.Session {
		t.Helper()
		session, err := store.CreateSession(input)
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	setRunning := func(id string, running bool) {
		t.Helper()
		status := storage.StatusIdle
		if running {
			status = storage.StatusRunning
		}
		if err := store.UpdateSessionStatus(id, status, "", time.Time{}); err != nil {
			t.Fatal(err)
		}
	}
	bot := create(storage.CreateSession{Title: "Coordinator", SourceType: storage.SourceBot})
	main := create(storage.CreateSession{Title: "Prime", SourceType: storage.SourceBot})
	if err := store.SaveBot(storage.BotRecord{ThreadID: main.ID, WorkspaceID: storage.LocalWorkspaceID, Kind: "bot", Main: true}); err != nil {
		t.Fatal(err)
	}
	seat := create(storage.CreateSession{Title: "Coordinator in Group", SourceType: storage.SourceBotMember, SourceID: bot.ID})
	parent := create(storage.CreateSession{Title: "Waiting on the caller", ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	caller := create(storage.CreateSession{Title: "Caller", ParentID: parent.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	child := create(storage.CreateSession{Title: "Child", ParentID: target.ID})
	foreign := create(storage.CreateSession{Title: "Someone else's thread", WorkspaceID: "cloud-account"})
	setRunning(caller.ID, true)

	events := sessionevents.New()
	changes := events.Subscribe(t.Context(), target.ID)
	server := &Server{Store: store, Workspace: workspace, Events: events}
	service := threads.NewService(sqlitestore.NewSearchQueries(store), store).WithUserState(server.PatchThreadUserState)
	tools := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	service.AddMCPTools(tools)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return tools }, &mcp.StreamableHTTPOptions{JSONResponse: true})
	from := caller.ID
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set(mcpsession.HeaderName, from)
		handler.ServeHTTP(w, r)
	}))
	defer endpoint.Close()
	connection, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).
		Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: endpoint.URL}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	archive := func(ref string) *mcp.CallToolResult {
		t.Helper()
		result, err := connection.CallTool(t.Context(), &mcp.CallToolParams{Name: "archive_thread", Arguments: map[string]any{"threadId": ref}})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	archived := func(id string) bool {
		t.Helper()
		session, err := store.LoadSession(id)
		if err != nil {
			t.Fatal(err)
		}
		return session.Archived
	}
	refuse := func(ref, reason string) {
		t.Helper()
		result := archive(ref)
		if !result.IsError {
			t.Fatalf("archived %q: %+v", ref, result.StructuredContent)
		}
		if text := result.Content[0].(*mcp.TextContent).Text; !strings.Contains(text, reason) {
			t.Fatalf("archive %q error = %q, want %q", ref, text, reason)
		}
	}

	refuse(caller.ID, "current thread")
	refuse(parent.ID, "stop_thread")
	refuse(bot.ID, "bot")
	refuse(main.ID, "bot")
	refuse(seat.ID, "bot")
	refuse(foreign.ID, storage.ErrSessionNotFound.Error())
	refuse("missing", storage.ErrSessionNotFound.Error())
	refuse(" ", "threadId is required")
	setRunning(child.ID, true)
	refuse(target.Slug, "stop_thread")
	setRunning(child.ID, false)
	from = ""
	refuse(target.ID, "current Jaz thread")
	from = bot.ID
	refuse(bot.ID, "current thread")
	for _, session := range []storage.Session{caller, parent, bot, main, seat, target, child, foreign} {
		if archived(session.ID) {
			t.Fatalf("refused call archived %q", session.Title)
		}
	}

	for range 2 {
		result := archive(target.Slug)
		encoded, err := json.Marshal(result.StructuredContent)
		if err != nil || result.IsError {
			t.Fatalf("archive failed: %+v %v", result, err)
		}
		var out threads.ArchiveResponse
		if err := json.Unmarshal(encoded, &out); err != nil || out != (threads.ArchiveResponse{ThreadID: target.ID, Title: target.Title, Archived: true}) {
			t.Fatalf("archive result = %s %v", encoded, err)
		}
	}
	if !archived(target.ID) || !archived(child.ID) {
		t.Fatal("the thread and its child were not archived together")
	}
	select {
	case event := <-changes:
		if event.Type != sessionevents.TypeSession {
			t.Fatalf("wrong session event: %+v", event)
		}
	case <-time.After(time.Second):
		t.Fatal("archiving did not publish a session event")
	}
	waitFor(t, 2*time.Second, func() bool {
		_, err := os.Stat(worktree)
		return os.IsNotExist(err)
	})
}
