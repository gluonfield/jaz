//go:build browserintegration

package acp_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/bots"
	botapi "github.com/gluonfield/jaz/backend/internal/httpapi/bots"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
)

func TestBotListElectron(t *testing.T) {
	if suite := os.Getenv("JAZ_BROWSER_SMOKE_SUITE"); suite != "" && suite != "bots-live" {
		return
	}
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	think := filepath.Join(root, "thinking")
	release := filepath.Join(root, "release")
	manager := newFakeAgentManager(t, store, root, map[string]string{
		"JAZ_FAKE_ACP_UNIQUE_SESSION": "1",
		"JAZ_FAKE_ACP_THINK_HOLD":     think,
		"JAZ_FAKE_ACP_RELEASE_FILE":   release,
	})
	defer manager.Close()
	bus := sessionevents.New()
	manager.Events = bus
	logger := log.New(io.Discard)
	serverCore := &server.Server{Store: store, ACP: manager, Events: bus}
	manager.TurnFinished = serverCore.HandleACPTurnFinished
	inst := instructions.NewLocalFSStore(root, instructions.WithBotHomeResolver(bots.HomeResolver(store)))
	service := bots.NewService(store, filepath.Join(root, "bots"), inst, manager, serverCore, serverCore, loops.NewService(store, nil, logger), bus, logger)
	bot, err := service.Primary(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	worker, err := manager.Spawn(t.Context(), acp.SpawnRequest{Slug: "worker", ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	handler := botapi.NewHandler(service, bus)
	mux := http.NewServeMux()
	mux.Handle("/", serverCore.Handler())
	mux.HandleFunc("GET /v1/bots", handler.List)
	mux.HandleFunc("GET /v1/bots/events", handler.Events)
	mux.HandleFunc("POST /exercise/{step}", func(w http.ResponseWriter, r *http.Request) {
		id := bot.ID
		if r.URL.Query().Get("worker") != "" {
			id = worker.SessionID
		}
		var err error
		switch r.PathValue("step") {
		case "start":
			_ = os.Remove(release)
			err = os.WriteFile(think, nil, 0600)
			if err == nil {
				_, err = manager.Send(r.Context(), acp.SendRequest{Session: id, Message: "until released", ParentVisible: true, Completion: acp.CompletionInline})
			}
		case "work":
			err = os.Remove(think)
		case "finish":
			err = os.WriteFile(release, nil, 0600)
		case "short":
			_, err = manager.Send(r.Context(), acp.SendRequest{Session: id, Message: "answer in the final reply", Completion: acp.CompletionInline})
		case "ask":
			_, err = manager.Send(r.Context(), acp.SendRequest{Session: id, Message: "ask then block", ParentVisible: true, Completion: acp.CompletionInline})
		case "cancel":
			_, err = manager.Stop(r.Context(), id)
		case "status":
			var current bots.Bot
			current, err = service.Load(bot.ID)
			if err == nil {
				_ = json.NewEncoder(w).Encode(current)
				return
			}
		default:
			http.NotFound(w, r)
			return
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"id": bot.ID})
	})
	runBotElectron(t, mux, "bots-live")
}

func TestBotSendElectron(t *testing.T) {
	if suite := os.Getenv("JAZ_BROWSER_SMOKE_SUITE"); suite != "" && suite != "send-appear" {
		return
	}
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{
		"JAZ_FAKE_ACP_NATIVE_STEERING": "1",
		"JAZ_FAKE_ACP_UNIQUE_SESSION":  "1",
	})
	bot, err := jaz.bots.Primary(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	thread, err := jaz.manager.CreateSession(t.Context(), acp.SpawnRequest{Slug: "conversation", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	history := sessionsapi.NewMessagesHandler(transcript.NewService(store, jaz.manager))
	jaz.server.Routes = server.Routes{{Pattern: "GET /v1/threads/{id}/messages", Handler: http.HandlerFunc(history.CanonicalHistory)}}
	mux := http.NewServeMux()
	mux.Handle("/", jaz.server.Handler())
	mux.HandleFunc("GET /exercise-chats", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"thread": thread.ID, "bot": bot})
	})
	runBotElectron(t, mux, "send-appear")
}

func runBotElectron(t *testing.T, mux http.Handler, suite string) {
	t.Helper()
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "*")
		if r.Method == http.MethodOptions {
			return
		}
		mux.ServeHTTP(w, r)
	}))
	defer httpServer.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	command := exec.CommandContext(ctx, os.Getenv("JAZ_ELECTRON_BINARY"), filepath.Join(os.Getenv("JAZ_BROWSER_SMOKE_DIR"), "main.js"))
	command.Env = append(os.Environ(), "JAZ_BROWSER_SMOKE_BACKEND="+httpServer.URL, "JAZ_BROWSER_SMOKE_SUITE="+suite, "JAZ_BROWSER_SMOKE_TIMEOUT_MS=110000")
	output, err := command.CombinedOutput()
	t.Log(string(output))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(output), `{"ok":true,"checks":[`) {
		t.Fatal("Electron exited without completing the live bot checks")
	}
}
