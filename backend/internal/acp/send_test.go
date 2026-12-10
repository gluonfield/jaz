package acp

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/acp-transport/stdio"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

type rejectingMessageStore struct{ Store }

func TestSteerBeforeAgentStartsIsUnsupported(t *testing.T) {
	manager := &Manager{}
	_, err := manager.Steer(context.Background(), SteerRequest{Session: "starting", Message: "follow-up"})
	if !errors.Is(err, ErrSteeringUnsupported) {
		t.Fatalf("steer without an active agent = %v", err)
	}
}

func (s rejectingMessageStore) UpdateTurn(string, storage.TurnUpdate, ...storage.Message) error {
	return errors.New("message persistence failed")
}

func (s rejectingMessageStore) StartSessionTurn(string, storage.Turn, ...storage.Message) error {
	return errors.New("message persistence failed")
}

type rejectingStatusStore struct{ Store }

func (s rejectingStatusStore) StartSessionTurn(string, storage.Turn, ...storage.Message) error {
	return errors.New("status persistence failed")
}

func registerPromptTestAgent(t *testing.T, manager *Manager, session storage.Session, handler jsonrpc.HandlerFunc) (*jobState, *jsonrpc.Peer) {
	t.Helper()
	client, remote := net.Pipe()
	conn := newPromptTrackingConn(stdio.New(client, client))
	peer := jsonrpc.NewPeer(conn, jsonrpc.HandlerFunc(manager.handleJSONRPC))
	agent := jsonrpc.NewPeer(stdio.New(remote, remote), handler)
	t.Cleanup(func() {
		_ = agent.Close()
		manager.Close()
	})
	go agent.Serve(t.Context())
	go peer.Serve(t.Context())
	job := newIdleJob(session, "fake", "runtime-session", "", ModeState{})
	ac := &agentConn{peer: peer, promptTracker: conn}
	manager.trackPromptSends(ac, job)
	manager.addJob(job, newAgentProcess(ac))
	return job, agent
}

func newSendFixture(t *testing.T, wrap func(Store) Store) (*Manager, *jsonstore.Store, storage.Session, <-chan struct{}) {
	t.Helper()
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "send", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	manager := NewManager(wrap(store), Config{}, nil)
	called := make(chan struct{}, 1)
	registerPromptTestAgent(t, manager, session, func(_ context.Context, req jsonrpc.Request) (json.RawMessage, *jsonrpc.Error) {
		if req.Method != "session/prompt" {
			return nil, jsonrpc.MethodNotFound(req.Method)
		}
		called <- struct{}{}
		return json.RawMessage(`{"stopReason":"end_turn"}`), nil
	})
	return manager, store, session, called
}

func TestSendDoesNotStartAgentWhenUserMessageCannotPersist(t *testing.T) {
	manager, store, session, called := newSendFixture(t, func(store Store) Store {
		return rejectingMessageStore{Store: store}
	})

	_, err := manager.Send(t.Context(), SendRequest{Session: session.ID, Message: "keep me"})
	if err == nil || !strings.Contains(err.Error(), "start session turn: message persistence failed") {
		t.Fatalf("send error = %v", err)
	}
	select {
	case <-called:
		t.Fatal("agent started without a durable user message")
	default:
	}
	stored, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Status != storage.StatusIdle || stored.Turn != nil {
		t.Fatalf("session status = %q, turn = %+v, want idle without a turn", stored.Status, stored.Turn)
	}
}

func TestSendDoesNotStartAgentWhenInitialEventsCannotPersist(t *testing.T) {
	manager, _, session, called := newSendFixture(t, func(store Store) Store {
		return &failOnceEventStore{Store: store, fail: true}
	})
	finished := make(chan Job, 1)
	manager.TurnFinished = func(_ context.Context, result Job) { finished <- result }

	if _, err := manager.Send(t.Context(), SendRequest{Session: session.ID, Message: "keep me"}); err != nil {
		t.Fatal(err)
	}
	select {
	case result := <-finished:
		if result.State != StateFailed || !strings.Contains(result.Error, "injected event append failure") {
			t.Fatalf("turn result = %s: %s", result.State, result.Error)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("failed turn was not completed")
	}
	select {
	case <-called:
		t.Fatal("agent started without durable initial events")
	default:
	}
}

func TestSendDoesNotPersistMessageWhenTurnCannotBeReserved(t *testing.T) {
	manager, store, session, called := newSendFixture(t, func(store Store) Store {
		return rejectingStatusStore{Store: store}
	})

	_, err := manager.Send(t.Context(), SendRequest{Session: session.ID, Message: "keep me"})
	if err == nil || !strings.Contains(err.Error(), "start session turn: status persistence failed") {
		t.Fatalf("send error = %v", err)
	}
	select {
	case <-called:
		t.Fatal("agent started without a reserved turn")
	default:
	}
	messages, err := store.LoadMessages(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 0 {
		t.Fatalf("messages = %#v", messages)
	}
}

func TestReserveSteerDoesNotJoinTheTurnWhenItCannotPersist(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "failed-steer-persistence", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(session.ID, storage.Turn{}); err != nil {
		t.Fatal(err)
	}
	manager := NewManager(rejectingMessageStore{Store: store}, Config{}, nil)
	job := newIdleJob(session, "fake", "runtime-session", "", ModeState{})
	job.steerMethod = steerPromptQueueing
	job.startTurn(CompletionInline, false, false)
	// Steering waits for the turn's prompt to reach the agent.
	manager.promptSent(job)

	before := *job.turn
	_, err = manager.reserveSteer(job, SteerRequest{Session: session.ID, Message: "keep me", GoalRequested: true}, nil, &storage.TurnPrompt{Message: "keep me"})
	if err == nil || !strings.Contains(err.Error(), "reserve steering: message persistence failed") {
		t.Fatalf("reserve steer error = %v", err)
	}
	if after := job.turn; after.promptCalls != before.promptCalls || after.unsent != before.unsent || after.kept != 0 || after.steerSent != nil || after.goalRequested {
		t.Fatalf("failed steering joined the turn: %+v", after)
	}
}

// A steer that reaches reserveSteer after a retry wait ended but before its
// continuation reached the agent is refused; once the continuation is sent,
// steering joins the turn again.
func TestReserveSteerRefusesUntilTheRetryContinuationIsSent(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "retrying-steer", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(session.ID, storage.Turn{}); err != nil {
		t.Fatal(err)
	}
	manager := NewManager(store, Config{}, nil)
	job := newIdleJob(session, "fake", "runtime-session", "", ModeState{})
	job.steerMethod = steerNative
	job.startTurn(CompletionInline, false, false)
	manager.promptSent(job)
	job.mu.Lock()
	job.turn.waitToRetry(time.Hour)
	job.turn.endRetryWait()
	job.mu.Unlock()

	if _, err := manager.reserveSteer(job, SteerRequest{Session: session.ID, Message: "and the hotel"}, nil, &storage.TurnPrompt{Message: "and the hotel"}); !errors.Is(err, errPromptPending) {
		t.Fatalf("steer before the continuation was sent = %v, want it refused", err)
	}
	manager.promptSent(job)
	if _, err := manager.reserveSteer(job, SteerRequest{Session: session.ID, Message: "and the hotel"}, nil, &storage.TurnPrompt{Message: "and the hotel"}); err != nil {
		t.Fatalf("steer after the continuation was sent = %v", err)
	}
}
