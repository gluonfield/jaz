package swarm

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

func startSwarmTestTurn(t *testing.T, store *sqlite.Store, id string) {
	t.Helper()
	if err := store.StartSessionTurn(id, storage.Turn{}, storage.Message{Role: "user", FromUser: true, Content: "/swarm"}); err != nil {
		t.Fatal(err)
	}
}

func TestSwarmBoardCreationRequiresCurrentUserAuthorization(t *testing.T) {
	svc, runtime, root := workerTestService(t)
	ctx := t.Context()
	starts := 0
	runtime.onCreate = func() { starts++ }
	voiceHandoff := storage.UserMessageRecord("/swarm synthesized request", []storage.MessageContext{
		{Type: storage.ContextTypeVoice, ID: "voice", RequestID: "handoff", Text: "Please check the build."},
	}, nil)
	voiceHandoff.FromUser = true
	for _, message := range []storage.Message{
		voiceHandoff,
		{Role: "user", Content: "/swarm delegated prompt"},
		{Role: "user", FromUser: true, Content: "Should we use swarm?"},
		{Role: "assistant", Content: "/swarm"},
	} {
		if err := runtime.StartSessionTurn(root, storage.Turn{}, message); err != nil {
			t.Fatal(err)
		}
		_, titleErr := svc.Title(ctx, root, "Test board")
		planErr := svc.Plan(ctx, root, wire.SwarmPlan{Goal: wire.SwarmGoal{Title: "Test"}})
		_, addErr := svc.Add(ctx, root, AddInput{Name: "peer", Brief: "Run checks"})
		for _, err := range []error{titleErr, planErr, addErr} {
			if err == nil || !strings.Contains(err.Error(), "requires the user") {
				t.Fatalf("expected authorization error for %+v, got %v", message, err)
			}
		}
	}
	if _, err := svc.Overview(ctx, root, 0); !errors.Is(err, storage.ErrSwarmNotFound) || starts != 0 {
		t.Fatalf("unauthorized board or worker was created, starts=%d, err=%v", starts, err)
	}

	steer := storage.Message{Role: "user", FromUser: true, Content: "Yes, start a swarm."}
	if err := runtime.UpdateTurn(root, storage.TurnUpdate{User: true}, steer); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Add(ctx, root, AddInput{Name: "peer", Brief: "Run checks"}); err != nil {
		t.Fatal(err)
	}
	if err := runtime.StartSessionTurn(root, storage.Turn{}, storage.Message{Role: "user", Content: "Swarm board update"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Title(ctx, root, "Authorized board"); err != nil {
		t.Fatal(err)
	}
}

func TestSwarmCreationCannotBorrowApprovalFromASuccessorTurn(t *testing.T) {
	svc, runtime, root := workerTestService(t)
	session, err := runtime.LoadSession(root)
	if err != nil {
		t.Fatal(err)
	}
	runtime.onCreate = func() {
		next := storage.Turn{StartedAt: session.Turn.StartedAt.Add(time.Second)}
		optIn := storage.Message{Role: "user", FromUser: true, Content: "/swarm New assignment"}
		if err := runtime.StartSessionTurn(root, next, optIn); err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	_, err = svc.Add(ctx, root, AddInput{Name: "stale", Brief: "Old assignment"})
	if !errors.Is(err, storage.ErrSwarmOptIn) {
		t.Fatalf("stale board creation = %v", err)
	}
	if _, err := svc.Overview(ctx, root, 0); !errors.Is(err, storage.ErrSwarmNotFound) {
		t.Fatalf("stale turn created a board: %v", err)
	}
	runtime.onCreate = nil
	if _, err := svc.Add(ctx, root, AddInput{Name: "current", Brief: "New assignment"}); err != nil {
		t.Fatal(err)
	}
}
