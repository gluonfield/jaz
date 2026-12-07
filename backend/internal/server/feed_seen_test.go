package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

type failingUnreadStore struct {
	storage.Store
	err error
}

func (s failingUnreadStore) SetThreadUnread(string, bool) error { return s.err }

type completionObservingStore struct {
	storage.Store
	called chan string
}

func (s completionObservingStore) CompleteSession(id string, at time.Time) error {
	s.called <- id
	return s.Store.CompleteSession(id, at)
}

func TestACPTurnFinishedNamesItsTurnAndFinalReply(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	events := sessionevents.New()
	finished := events.Subscribe(t.Context(), "", sessionevents.TypeTurnFinished)
	server := &Server{Store: store, Events: events}
	for operation, reply := range map[string]string{"": "Done.", acp.ActiveOperationCompact: ""} {
		session, err := store.CreateSession(storage.CreateSession{Slug: "finished"})
		if err != nil {
			t.Fatal(err)
		}
		if err := store.StartSessionTurn(session.ID, storage.Turn{ActiveOperation: operation}); err != nil {
			t.Fatal(err)
		}
		running, err := store.LoadSession(session.ID)
		if err != nil {
			t.Fatal(err)
		}
		server.HandleACPTurnFinished(context.Background(), acp.Job{
			ID: session.ID, State: acp.StateIdle, StopReason: acp.StopReasonEndTurn, ActiveOperation: operation, Reply: "Done.",
		})
		event := <-finished
		if event.ACP.Assistant != reply || !event.ACP.TurnStartedAt.Equal(running.Turn.StartedAt) {
			t.Fatalf("operation %q finished as %#v", operation, event.ACP)
		}
		loaded, err := store.LoadSession(session.ID)
		if err != nil {
			t.Fatal(err)
		}
		if loaded.Status != storage.StatusIdle || loaded.CompletedAt.IsZero() {
			t.Fatalf("completed session = %#v", loaded)
		}
	}
}

func TestACPTurnFinishedSerializesThroughSessionLock(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{Slug: "serialized-finish"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.UpdateSessionStatus(session.ID, storage.StatusRunning, "", session.LastAttentionAt); err != nil {
		t.Fatal(err)
	}

	completed := make(chan string, 1)
	locks := sessionlock.New()
	release := locks.Lock(session.ID)
	server := &Server{
		Store: completionObservingStore{Store: store, called: completed},
		Locks: locks,
	}
	started := make(chan struct{})
	done := make(chan struct{})
	go func() {
		close(started)
		server.HandleACPTurnFinished(context.Background(), acp.Job{ID: session.ID, State: acp.StateIdle})
		close(done)
	}()

	<-started
	select {
	case id := <-completed:
		t.Fatalf("session %q completed while its lock was blocked", id)
	case <-time.After(100 * time.Millisecond):
	}
	release()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("completion did not finish after the lock was released")
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Status != storage.StatusIdle || !loaded.Unread {
		t.Fatalf("completed session = %#v", loaded)
	}
}

func TestSessionSeenActionClearsFeed(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	session, err := store.CreateSession(storage.CreateSession{Slug: "seen-me"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{Type: "acp_message", Content: "ping"}); err != nil {
		t.Fatal(err)
	}
	if err := store.SetThreadUnread(session.ID, true); err != nil {
		t.Fatal(err)
	}

	feed, err := store.LoadFeed()
	if err != nil {
		t.Fatal(err)
	}
	if len(feed) != 1 {
		t.Fatalf("feed before seen = %d, want 1", len(feed))
	}

	handler := (&Server{Store: store}).Handler()
	req := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+session.ID+"/seen", nil)
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("seen status = %d, body = %s", res.Code, res.Body.String())
	}

	feed, err = store.LoadFeed()
	if err != nil {
		t.Fatal(err)
	}
	if len(feed) != 0 {
		t.Fatalf("feed after seen = %d, want 0", len(feed))
	}
}

func TestSessionSeenActionReportsStorageFailure(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	session, err := store.CreateSession(storage.CreateSession{Slug: "seen-failure"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetThreadUnread(session.ID, true); err != nil {
		t.Fatal(err)
	}
	want := errors.New("unread write failed")
	handler := (&Server{Store: failingUnreadStore{Store: store, err: want}}).Handler()
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/v1/sessions/"+session.ID+"/seen", nil))

	if res.Code != http.StatusInternalServerError {
		t.Fatalf("seen status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.Unread {
		t.Fatal("failed seen mutation cleared unread state")
	}
}

func TestSessionSeenActionSkipsWriteWhenAlreadySeen(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	session, err := store.CreateSession(storage.CreateSession{Slug: "already-seen"})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: failingUnreadStore{Store: store, err: errors.New("unexpected write")}}).Handler()
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/v1/sessions/"+session.ID+"/seen", nil))

	if res.Code != http.StatusOK {
		t.Fatalf("seen status = %d, body = %s", res.Code, res.Body.String())
	}
}
