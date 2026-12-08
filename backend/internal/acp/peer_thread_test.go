package acp_test

import (
	"context"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

func TestSwarmParkFinishesTheTurnWithoutAnInterruption(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := newFakeAgentManager(t, store, t.TempDir(), map[string]string{
		"JAZ_FAKE_ACP_CANCEL_END_TURN": "1",
	})
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: "fake"})
	if err != nil {
		t.Fatal(err)
	}
	id := spawned.SessionID
	if _, err := manager.Send(ctx, acp.SendRequest{Session: id, Message: "block until cancelled", Completion: acp.CompletionInline}); err != nil {
		t.Fatal(err)
	}
	park := manager.PrepareThreadPark(id)
	if park == nil {
		t.Fatal("park hook did not capture the running turn")
	}
	park()
	job, err := manager.Wait(ctx, acp.WaitRequest{Session: id, Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if job.State != acp.StateIdle || job.StopReason != acp.StopReasonParked {
		t.Fatalf("parked turn state = %s/%s", job.State, job.StopReason)
	}
	events, err := store.LoadSessionEvents(id)
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range events {
		if event.ACP != nil && event.ACP.State == acp.StateCancelled {
			t.Fatal("park published a cancellation state")
		}
	}
}
