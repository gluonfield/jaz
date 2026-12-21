package bots

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	botcore "github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/botdoc"
)

func newHomeHandler(t *testing.T) (*Handler, *sqlitestore.Store, botcore.Bot) {
	t.Helper()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	logger := log.New(io.Discard)
	manager := acp.NewManager(store, acp.Config{Root: root, Agents: map[string]acp.AgentConfig{"fixture": {Command: "unused"}}}, logger)
	t.Cleanup(func() {
		manager.Close()
		_ = store.Close()
	})
	service := botcore.NewService(store, filepath.Join(root, "bots"), manager, nil, nil, loops.NewService(store, nil, logger), sessionevents.New(), logger)
	bot, err := service.Create(t.Context(), botcore.CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	return NewHandler(service, sessionevents.New()), store, bot
}

func TestCancelledActivityRequestDoesNotWriteAResponse(t *testing.T) {
	handler, _, bot := newHomeHandler(t)
	ctx, cancel := context.WithCancel(t.Context())
	request := httptest.NewRequestWithContext(ctx, "GET", "/v1/bots/"+bot.ID+"/activity", nil)
	request.SetPathValue("bot", bot.ID)
	cancel()
	response := httptest.NewRecorder()
	handler.Activity(response, request)
	if response.Body.Len() != 0 {
		t.Fatalf("wrote activity after cancellation: %s", response.Body)
	}
}

// botRoutes serves the bot routes the way the app mounts them and returns a
// caller that decodes each reply into into.
func botRoutes(t *testing.T, handler *Handler) func(method, path, body string, into any) int {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("PATCH /v1/bots/{bot}", handler.Update)
	mux.HandleFunc("GET /v1/bots/{bot}/files", handler.Files)
	mux.HandleFunc("PUT /v1/bots/{bot}/files/{name}", handler.SaveFile)
	return func(method, path, body string, into any) int {
		t.Helper()
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, httptest.NewRequest(method, path, strings.NewReader(body)))
		if into != nil {
			if err := json.Unmarshal(recorder.Body.Bytes(), into); err != nil {
				t.Fatalf("%s %s: %v in %s", method, path, err, recorder.Body)
			}
		}
		return recorder.Code
	}
}

func TestBotFilesSaveOnlyOverTheVersionRead(t *testing.T) {
	handler, store, bot := newHomeHandler(t)
	call := botRoutes(t, handler)
	files := "/v1/bots/" + bot.ID + "/files"

	var listed struct{ Files []botcore.File }
	if code := call("GET", files, "", &listed); code != http.StatusOK || len(listed.Files) != 2 || listed.Files[1].Name != "MEMORY.md" || listed.Files[1].Version != "" {
		t.Fatalf("GET files = %d %+v", code, listed)
	}
	var saved botcore.File
	if code := call("PUT", files+"/MEMORY.md", `{"content":"Biscuit is a dog.\n","version":""}`, &saved); code != http.StatusOK || saved.Content != "Biscuit is a dog.\n" || saved.Version == "" {
		t.Fatalf("creating MEMORY.md = %d %+v", code, saved)
	}
	if code := call("PUT", files+"/MEMORY.md", `{"version":"`+saved.Version+`"}`, nil); code != http.StatusBadRequest {
		t.Fatalf("missing content must not clear Memory, got %d", code)
	}
	var current botcore.File
	if code := call("PUT", files+"/MEMORY.md", `{"content":"lost\n","version":""}`, &current); code != http.StatusConflict || current.Content != "Biscuit is a dog.\n" || current.Version != saved.Version {
		t.Fatalf("saving over a stale version = %d %+v, want 409 with the file as it is", code, current)
	}
	if code := call("PUT", files+"/notes.md", `{"content":"x"}`, nil); code != http.StatusBadRequest {
		t.Fatalf("saving a file that is not an identity file = %d, want 400", code)
	}
	if code := call("GET", "/v1/bots/missing/files", "", nil); code != http.StatusNotFound {
		t.Fatalf("files of a missing bot = %d, want 404", code)
	}
	// The user's edit is recorded in the bot's thread.
	events, err := store.LoadBotActivity(bot.ID, time.Unix(0, 0))
	if err != nil || len(events) != 1 || events[0].BotActivity.Kind != "file_edited" || events[0].BotActivity.Label != "Memory" {
		t.Fatalf("events after the user's edit = %+v, %v", events, err)
	}
}

func TestBotUpdateCannotReplaceInstructions(t *testing.T) {
	handler, _, bot := newHomeHandler(t)
	call := botRoutes(t, handler)
	path := "/v1/bots/" + bot.ID
	var saved botcore.File
	if code := call("PUT", path+"/files/BOTS.md", `{"content":"Sign every report as Gimli.","version":""}`, &saved); code != http.StatusOK {
		t.Fatalf("saving Instructions = %d", code)
	}
	var refused struct{ Error string }
	if code := call("PATCH", path, `{"name":"Scout","prompt":"Sign nothing."}`, &refused); code != http.StatusBadRequest || !strings.Contains(refused.Error, "prompt") {
		t.Fatalf("a bot update carrying Instructions = %d %q, want 400 naming the field", code, refused.Error)
	}
	var listed struct{ Files []botcore.File }
	if code := call("GET", path+"/files", "", &listed); code != http.StatusOK || listed.Files[0].Content != "Sign every report as Gimli." || listed.Files[0].Version != saved.Version {
		t.Fatalf("Instructions after the refused update = %d %+v", code, listed.Files)
	}
	var updated botcore.Bot
	if code := call("PATCH", path, `{"name":"Scout","avatar":{"shape":"hex","color":"teal"},"plugins":["gmail"],"inherit_plugins":false}`, &updated); code != http.StatusOK || updated.Name != "Scout" || updated.Avatar.Shape != "hex" {
		t.Fatalf("a bot update without Instructions = %d %+v", code, updated)
	}
}

func TestOversizedBotInstructionsCanOnlyShrink(t *testing.T) {
	handler, store, bot := newHomeHandler(t)
	call := botRoutes(t, handler)
	path := "/v1/bots/" + bot.ID + "/files/BOTS.md"
	// Migration 0127 joined each role to its Instructions without a size check.
	merged := strings.Repeat("r", botdoc.MaxBytes) + "\n\nSign every report as Gimli."
	seeded, conflict, err := store.SaveLocalInstruction(t.Context(), storage.LocalInstruction{
		Scope: "bot", ScopeID: bot.ID, Kind: string(botdoc.Instructions), BodyMD: merged,
		Version: instructions.Digest([]byte(merged)), UpdatedAt: time.Now().UTC(),
	}, "")
	if err != nil || conflict {
		t.Fatalf("seeding the merged document: conflict=%v, %v", conflict, err)
	}
	save := func(content, version string, into any) int {
		t.Helper()
		body, err := json.Marshal(botdoc.Edit{Content: content, Version: version})
		if err != nil {
			t.Fatal(err)
		}
		return call("PUT", path, string(body), into)
	}
	const limit = "Instructions can hold up to 256 KB"
	for name, content := range map[string]string{"longer": merged + "!", "the same size": "s" + merged[1:]} {
		var refused struct{ Error string }
		if code := save(content, seeded.Version, &refused); code != http.StatusBadRequest || refused.Error != limit {
			t.Fatalf("an oversized edit that is %s = %d %q, want 400 %q", name, code, refused.Error, limit)
		}
	}
	var current botcore.File
	if code := save("stale", "outdated", &current); code != http.StatusConflict || current.Content != merged || current.Version != seeded.Version {
		t.Fatalf("a stale edit = %d with %d bytes at %q, want 409 with the stored document", code, len(current.Content), current.Version)
	}
	if code := save(merged[1:], "outdated", &current); code != http.StatusConflict || current.Version != seeded.Version {
		t.Fatalf("a stale oversized edit = %d at %q, want 409 with the stored document", code, current.Version)
	}
	shorter := merged[:len(merged)-10]
	var shrunk botcore.File
	if code := save(shorter, seeded.Version, &shrunk); code != http.StatusOK || shrunk.Content != shorter {
		t.Fatalf("shortening an oversized document = %d with %d bytes, want 200", code, len(shrunk.Content))
	}
	var fitted botcore.File
	if code := save("Sign every report as Gimli.", shrunk.Version, &fitted); code != http.StatusOK {
		t.Fatalf("bringing the document within the limit = %d", code)
	}
	var refused struct{ Error string }
	if code := save(merged, fitted.Version, &refused); code != http.StatusBadRequest || refused.Error != limit {
		t.Fatalf("growing a document past the limit = %d %q, want 400 %q", code, refused.Error, limit)
	}
}
