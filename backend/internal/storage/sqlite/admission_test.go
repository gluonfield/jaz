package sqlite

import (
	"errors"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/turnengine"
)

func TestSteerReservationCannotMutateSuccessor(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	start := func(id string) {
		t.Helper()
		if err := store.StartSessionTurn(session.ID, storage.Turn{ID: id}); err != nil {
			t.Fatal(err)
		}
	}
	start("first")
	input := storage.TurnInput{Command: turnengine.Command{Mode: turnengine.SendMode}, CanSteer: true}
	plan, err := store.DecideTurn(session.ID, input)
	if err != nil || plan.Action != turnengine.Steer {
		t.Fatalf("steer admission = %v (%v)", plan.Action, err)
	}
	start("successor")
	stale := storage.TurnUpdate{ExpectedTurnID: plan.Session.Turn.ID, GoalRequested: true, User: true}
	if err := store.UpdateTurn(session.ID, stale, storage.UserMessageRecord("late", nil, nil)); !errors.Is(err, storage.ErrQueueChanged) {
		t.Fatalf("stale reservation = %v", err)
	}
	current, err := store.LoadSession(session.ID)
	if err != nil || current.Turn == nil || current.Turn.ID != "successor" || current.Turn.GoalRequested {
		t.Fatalf("successor = %+v (%v)", current.Turn, err)
	}
	messages, err := store.LoadMessages(session.ID)
	if err != nil || len(messages) != 0 {
		t.Fatalf("stale steer reached transcript = %+v (%v)", messages, err)
	}
}
