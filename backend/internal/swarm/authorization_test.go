package swarm

import (
	"errors"
	"strings"
	"testing"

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
	for _, message := range []storage.Message{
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
