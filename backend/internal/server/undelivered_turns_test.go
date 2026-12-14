package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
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
				Command: os.Args[0], Args: []string{"-test.run=^TestCloudExecutionACPProcess$"},
				Env: map[string]string{"JAZ_TEST_CLOUD_EXECUTION_CANCEL": filepath.Join(root, "cancel")},
			}},
		}, nil)
		manager.Events = sessionevents.New()
		srv := &Server{Store: store, ACP: manager, Events: manager.Events, Locks: sessionlock.New()}
		messages := sessionsapi.NewMessagesHandler(transcript.NewService(store, manager))
		srv.Routes = Routes{{Pattern: "GET /v1/sessions/{session}/messages", Handler: messages}}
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
		for _, query := range []string{"", "?before_message_seq=2&history_revision=1", "?after_seq=0&history_revision=1"} {
			res := canonicalRequest(srv.Handler(), "GET", "/v1/sessions/"+session.ID+"/messages"+query, "")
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

type offlineRunnerBridge struct {
	stubModeBBridge
	calls       atomic.Int32
	online      atomic.Bool
	claimed     atomic.Bool
	interrupted atomic.Bool
}

func (b *offlineRunnerBridge) StartLocalTurn(ctx context.Context, workspace, thread string, req cloudsync.StartLocalTurnRequest) (protocol.LocalTurnLease, int, error) {
	if req.ClaimNext && b.online.Load() && b.claimed.CompareAndSwap(false, true) {
		return protocol.LocalTurnLease{
			Turn:  protocol.Turn{ID: "lost-receipt", ClientRequestID: "offline", ThreadID: thread},
			Input: &protocol.ThreadPrompt{Text: "do not execute"}, TurnEpoch: 1, LeaseUntil: time.Now().Add(time.Minute),
		}, http.StatusCreated, nil
	}
	if !req.ClaimNext {
		b.calls.Add(1)
		if !b.online.Load() {
			return protocol.LocalTurnLease{}, http.StatusServiceUnavailable, errors.New("offline")
		}
	}
	return b.stubModeBBridge.StartLocalTurn(ctx, workspace, thread, req)
}

func (b *offlineRunnerBridge) CompleteLocalTurn(_ context.Context, ref cloudsync.LocalTurnRef, req protocol.CompleteLocalTurnRequest) error {
	b.interrupted.Store(ref.TurnID == "lost-receipt" && req.Status == "interrupted")
	return nil
}

func TestDiscardPendingMachineSendStopsDelivery(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bridge := &offlineRunnerBridge{}
	runner, err := store.CreateSession(storage.CreateSession{
		Runtime: storage.RuntimeACP, RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Agent: "fixture"},
		SourceType: storage.SourceCloudLocalExec, SourceID: "thread", WorkspaceID: bridge.ActiveWorkspaceID(),
	})
	if err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{job: acp.Job{ID: runner.ID, State: acp.StateIdle}}
	srv := &Server{Store: store, Cloud: bridge, ACP: manager, Events: sessionevents.New(), Locks: sessionlock.New()}
	handler := srv.Handler()
	const path = "/v1/threads/thread"
	const input = `{"text":"do not execute","client_request_id":"offline"}`
	res := canonicalRequest(handler, "POST", path+"/turns", input)
	var submission protocol.TurnSubmission
	if res.Code != 202 || json.Unmarshal(res.Body.Bytes(), &submission) != nil || submission.Turn.Status != "pending" || submission.Turn.ClientRequestID != "offline" {
		t.Errorf("persisted retry must be pending, got %d %s", res.Code, res.Body)
	}
	res = canonicalRequest(handler, "GET", path+"/outbox", "")
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"client_request_id":"offline"`) || strings.Contains(res.Body.String(), `"error"`) {
		t.Fatalf("pending retry must be visible: %d %s", res.Code, res.Body)
	}
	res = canonicalRequest(handler, "POST", path+"/outbox", `{"op":"discard","client_request_id":"offline"}`)
	if res.Code != 200 {
		t.Fatalf("discard: %d %s", res.Code, res.Body)
	}
	queued, err := store.LoadSession(runner.ID)
	if err != nil || len(queued.QueuedMessages) != 0 {
		t.Fatalf("discard left durable retry: %+v (%v)", queued.QueuedMessages, err)
	}
	// A server may have accepted the request just before the network failed.
	// Reconnect by claiming that lease after deleting its local retry.
	unlock := srv.lockSession("cloud-local:" + runner.SourceID)
	calls := bridge.calls.Load()
	bridge.online.Store(true)
	srv.kickCloudLocalQueue(bridge, runner.WorkspaceID, runner.SourceID, runner.ID)
	unlock()
	key := cloudLocalKey(runner.WorkspaceID, runner.SourceID)
	waitFor(t, 10*time.Second, func() bool {
		_, draining := srv.cloudLocalQueueDrains.Load(key)
		return !draining
	})
	if !bridge.interrupted.Load() {
		t.Fatal("the discarded lease was not interrupted")
	}
	manager.mu.Lock()
	sent := manager.sent.Message
	manager.mu.Unlock()
	if sent != "" {
		t.Fatalf("delivered a discarded lease to the agent: %q", sent)
	}
	res = canonicalRequest(handler, "POST", path+"/turns", input)
	if res.Code != http.StatusConflict || bridge.calls.Load() != calls {
		t.Fatalf("replayed deleted message reached Cloud: %d %s (%d attempts)", res.Code, res.Body, bridge.calls.Load())
	}
}
