package server

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/acp-transport/stdio"
	"github.com/gluonfield/jaz/backend/internal/acp"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/backend/internal/transcript"
	"github.com/gluonfield/jaz/protocol"
)

func TestRejectedPlanDoesNotBlockNextSendAfterRestart(t *testing.T) {
	root := t.TempDir()
	start := func() (*Server, func()) {
		store, err := sqlitestore.New(root)
		if err != nil {
			t.Fatal(err)
		}
		manager := acp.NewManager(store, acp.Config{
			Root: root, Workspace: filepath.Join(root, "workspace"),
			Agents: map[string]acp.AgentConfig{"fixture": {
				Command: os.Args[0], Env: map[string]string{"JAZ_TEST_NO_PLAN_AGENT": "1"},
			}},
		}, nil)
		manager.Events = sessionevents.New()
		srv := &Server{Store: store, ACP: manager, Events: manager.Events, Locks: sessionlock.New()}
		messages := sessionsapi.NewMessagesHandler(transcript.NewService(store, manager))
		srv.Routes = Routes{{Pattern: "GET /v1/threads/{id}/messages", Handler: messages}}
		manager.TurnFinished = srv.HandleACPTurnFinished
		return srv, func() {
			manager.Close()
			store.Close()
		}
	}
	srv, stop := start()
	defer func() { stop() }()
	session, err := srv.Store.CreateSession(storage.CreateSession{
		Runtime: storage.RuntimeACP, RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Agent: "fixture"},
	})
	if err != nil {
		t.Fatal(err)
	}
	path := "/v1/threads/" + session.ID
	post := func(suffix, body string) {
		t.Helper()
		res := canonicalRequest(srv.Handler(), "POST", path+suffix, body)
		if res.Code/100 != 2 {
			t.Fatalf("POST %s: %d %s", suffix, res.Code, res.Body)
		}
	}
	wait := func(status string) storage.Session {
		t.Helper()
		var current storage.Session
		waitFor(t, 20*time.Second, func() bool {
			var err error
			current, err = srv.Store.LoadSession(session.ID)
			if err != nil {
				t.Fatal(err)
			}
			return current.Status == status
		})
		return current
	}
	const plan = `{"client_request_id":"plan","text":"design it","plan_requested":true}`
	post("/turns", plan)
	failed := wait(storage.StatusError)
	if !strings.Contains(failed.Error, "does not expose plan mode") {
		t.Fatal(failed.Error)
	}
	stop()
	srv, stop = start()
	if err := srv.ResumeQueuedTurns(); err != nil {
		t.Fatal(err)
	}
	post("/turns", `{"client_request_id":"normal","text":"just answer"}`)
	wait(storage.StatusIdle)
	messages, err := srv.Store.(*sqlitestore.Store).LoadMessageRecords(session.ID)
	if err != nil || len(messages) != 2 || messages[0].Content != "design it" || messages[1].Content != "just answer" {
		t.Fatalf("transcript after restart: %+v (%v)", messages, err)
	}
	events, err := srv.Store.LoadSessionEvents(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	var replies []string
	for _, event := range events {
		if event.Type == protocol.TypeACPMessage {
			replies = append(replies, event.Content)
		}
	}
	if len(replies) != 1 || !strings.Contains(replies[0], "Answer to just answer") {
		t.Fatalf("agent replies after restart: %q", replies)
	}
	db := srv.Store.(*sqlitestore.Store)
	history, err := threads.NewService(sqlitestore.NewSearchQueries(db), db).Context(t.Context(), threads.ContextRequest{Session: session.ID, Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(history.Messages) < 2 || !strings.Contains(history.Messages[0].DeliveryError, "does not expose plan mode") || history.Messages[1].DeliveryError != "" {
		t.Fatalf("wrong delivery state in read_thread: %+v", history.Messages)
	}
	loadFailure := func() {
		t.Helper()
		res := canonicalRequest(srv.Handler(), "GET", path+"/outbox", "")
		var entries []threads.OutboxEntry
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &entries) != nil || len(entries) != 1 ||
			entries[0].ClientRequestID != "plan" || !strings.Contains(entries[0].Error, "does not expose plan mode") {
			t.Fatalf("missing startup failure: %d %s", res.Code, res.Body)
		}
		for _, query := range []string{"", "?before_seq=2&history_revision=1", "?after_seq=0&history_revision=1"} {
			res := canonicalRequest(srv.Handler(), "GET", "/v1/threads/"+session.ID+"/messages"+query, "")
			var page struct {
				Outbox []threads.OutboxEntry
			}
			if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &page) != nil || len(page.Outbox) != 1 || page.Outbox[0] != entries[0] {
				t.Errorf("history %q lost the rejected send: %d %+v", query, res.Code, page.Outbox)
			}
		}
	}
	loadFailure()
	post("/outbox", `{"op":"retry","client_request_id":"plan"}`)
	wait(storage.StatusError)
	loadFailure()
	post("/outbox", `{"op":"discard","client_request_id":"plan"}`)
	messages, err = srv.Store.(*sqlitestore.Store).LoadMessageRecords(session.ID)
	if err != nil || len(messages) != 1 || messages[0].Content != "just answer" {
		t.Fatalf("discard changed the wrong messages: %+v (%v)", messages, err)
	}
}

func runNoPlanAgent() {
	var peer *jsonrpc.Peer
	peer = jsonrpc.NewPeer(stdio.New(os.Stdin, os.Stdout), jsonrpc.HandlerFunc(func(ctx context.Context, req jsonrpc.Request) (json.RawMessage, *jsonrpc.Error) {
		switch req.Method {
		case "initialize":
			return json.RawMessage(`{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}`), nil
		case "session/new":
			return json.RawMessage(`{"sessionId":"fixture-session"}`), nil
		case "session/load":
			return json.RawMessage(`{}`), nil
		case "session/prompt":
			var input struct {
				SessionID string
				Prompt    []struct{ Text string }
			}
			if err := json.Unmarshal(req.Params, &input); err != nil || len(input.Prompt) == 0 {
				return nil, jsonrpc.InvalidParams("prompt text is required", nil)
			}
			message := "Answer to " + input.Prompt[len(input.Prompt)-1].Text
			if err := peer.Notify(ctx, "session/update", map[string]any{
				"sessionId": input.SessionID, "update": map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": message}},
			}); err != nil {
				return nil, jsonrpc.InternalError(err.Error(), nil)
			}
			return json.RawMessage(`{"stopReason":"end_turn"}`), nil
		default:
			return nil, jsonrpc.MethodNotFound(req.Method)
		}
	}))
	_ = peer.Serve(context.Background())
}
