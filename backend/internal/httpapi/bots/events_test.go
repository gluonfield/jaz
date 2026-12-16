package bots

import (
	"bufio"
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
)

func TestBotStreamSnapshotsAndPublishesChangesAcrossThreads(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	logger := log.New(io.Discard)
	bus := sessionevents.New()
	manager := acp.NewManager(store, acp.Config{Root: root, Agents: map[string]acp.AgentConfig{"fixture": {Command: "unused"}}}, logger)
	defer manager.Close()
	inst := instructions.NewLocalFSStore(root, instructions.WithBotHomeResolver(botcore.HomeResolver(store)))
	service := botcore.NewService(store, filepath.Join(root, "bots"), inst, manager, nil, nil, loops.NewService(store, nil, logger), bus, logger)
	primary, err := service.Primary(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	handler := NewHandler(service, bus)
	httpServer := httptest.NewServer(http.HandlerFunc(handler.Events))
	defer httpServer.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, "GET", httpServer.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	scanner := bufio.NewScanner(response.Body)
	next := func(kind string, into any) {
		t.Helper()
		if !scanner.Scan() || scanner.Text() != "event: "+kind || !scanner.Scan() {
			t.Fatalf("expected %s, got %q: %v", kind, scanner.Text(), scanner.Err())
		}
		if err := json.Unmarshal([]byte(strings.TrimPrefix(scanner.Text(), "data: ")), into); err != nil {
			t.Fatal(err)
		}
		if !scanner.Scan() || scanner.Text() != "" {
			t.Fatal("missing event boundary")
		}
	}
	var initial listResponse
	next("snapshot", &initial)
	if len(initial.Bots) != 1 || initial.Bots[0].ID != primary.ID {
		t.Fatalf("initial = %+v", initial)
	}
	bot, err := service.Create(ctx, botcore.CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	var changed botcore.Bot
	next("changed", &changed)
	if changed.ID != bot.ID {
		t.Fatalf("created = %+v", changed)
	}
	if err := service.Pin([]string{primary.ID, bot.ID}); err != nil {
		t.Fatal(err)
	}
	pins := make(map[string]int)
	for range 2 {
		changed = botcore.Bot{}
		next("changed", &changed)
		pins[changed.ID] = changed.Pinned
	}
	if pins[primary.ID] != 1 || pins[bot.ID] != 2 {
		t.Fatalf("pins = %v", pins)
	}
	expectActivity := func(want bool) {
		t.Helper()
		var update struct {
			ID       string `json:"id"`
			Activity *bool  `json:"activity_changed"`
		}
		next("changed", &update)
		if update.ID != bot.ID || update.Activity == nil || *update.Activity != want {
			t.Fatalf("update = %+v, want %s activity_changed=%t", update, bot.ID, want)
		}
	}
	if err := store.AddUsage(bot.ID, storage.Usage{ContextTokens: 100}); err != nil {
		t.Fatal(err)
	}
	bus.Publish(sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeSession})
	expectActivity(false)
	bus.Publish(sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeBotActivity, BotActivity: &sessionevents.BotActivityEvent{Kind: "file_edited"}})
	expectActivity(false)
	if _, err := service.Commit(bot.ID, botcore.Commit{Request: "Check stock"}); err != nil {
		t.Fatal(err)
	}
	expectActivity(true)
	worker, err := store.CreateSession(storage.CreateSession{Slug: "worker", ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	// Transcript bursts are irrelevant to this projection and cannot overflow it.
	for range 1000 {
		bus.Publish(sessionevents.Event{SessionID: worker.ID, Type: sessionevents.TypeACPThought})
	}
	bus.Publish(sessionevents.Event{SessionID: worker.ID, Type: "permission_request"})
	expectActivity(true)
	if err := store.AddUsage(worker.ID, storage.Usage{InputTokens: 100}); err != nil {
		t.Fatal(err)
	}
	bus.Publish(sessionevents.Event{SessionID: worker.ID, Type: sessionevents.TypeSession})
	bus.Publish(sessionevents.Event{SessionID: worker.ID, Type: "acp_tool"})
	bus.Publish(sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeBotTasks})
	expectActivity(true)
	if err := store.SetBackgroundWork(worker.ID, true); err != nil {
		t.Fatal(err)
	}
	bus.Publish(sessionevents.Event{SessionID: worker.ID, Type: sessionevents.TypeSession})
	expectActivity(true)
	if err := store.UpdateSessionTitle(worker.ID, "Quote"); err != nil {
		t.Fatal(err)
	}
	bus.Publish(sessionevents.Event{SessionID: worker.ID, Type: sessionevents.TypeSession})
	expectActivity(true)
	peer, err := service.Create(ctx, botcore.CreateBot{Name: "Reviewer"})
	if err != nil {
		t.Fatal(err)
	}
	changed = botcore.Bot{}
	next("changed", &changed)
	group, err := service.CreateGroup("Team", []string{bot.ID, peer.ID})
	if err != nil {
		t.Fatal(err)
	}
	changed = botcore.Bot{}
	next("changed", &changed)
	seat, err := store.CreateSession(storage.CreateSession{Slug: "seat", ParentID: group.ID, SourceType: storage.SourceBotMember, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SaveMembership(storage.BotMembership{GroupID: group.ID, BotID: bot.ID, ThreadID: seat.ID}); err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(seat.ID, storage.Turn{StartedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	bus.Publish(sessionevents.Event{SessionID: seat.ID, Type: sessionevents.TypeSession})
	changed = botcore.Bot{}
	next("changed", &changed)
	changed = botcore.Bot{}
	next("changed", &changed)
	if changed.ID != group.ID || len(changed.Working) != 1 || changed.Working[0] != bot.ID {
		t.Fatalf("group work = %+v", changed)
	}
	if err := store.FinishSessionTurn(seat.ID, storage.StatusIdle, "", time.Now().UTC(), nil); err != nil {
		t.Fatal(err)
	}
	bus.Publish(sessionevents.Event{SessionID: seat.ID, Type: sessionevents.TypeSession})
	changed = botcore.Bot{}
	next("changed", &changed)
	changed = botcore.Bot{}
	next("changed", &changed)
	if changed.ID != group.ID || len(changed.Working) != 0 || changed.CompletedAt.IsZero() {
		t.Fatalf("group completion = %+v", changed)
	}
	if err := service.Delete(bot.ID); err != nil {
		t.Fatal(err)
	}
	changed = botcore.Bot{}
	next("changed", &changed)
	if changed.ID != group.ID || len(changed.Members) != 1 || changed.Members[0] != peer.ID {
		t.Fatalf("group after deleting its member = %+v", changed)
	}
	var removed string
	next("removed", &removed)
	if removed != bot.ID {
		t.Fatalf("removed = %q", removed)
	}
}
