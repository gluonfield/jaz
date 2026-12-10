package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessiongoal"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestClearGoalLetsRunningResponseFinish(t *testing.T) {
	for _, createGoal := range []bool{false, true} {
		t.Run(fmt.Sprint(createGoal), func(t *testing.T) {
			store, err := sqlitestore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			session, err := store.CreateSession(storage.CreateSession{Slug: "goal-clear", Runtime: storage.RuntimeACP})
			if err != nil {
				t.Fatal(err)
			}
			manager := NewManager(store, Config{}, nil)
			manager.Events = sessionevents.New()
			manager.TurnFinished = func(_ context.Context, job Job) {
				if err := store.CompleteSession(job.ID, time.Now().UTC()); err != nil {
					t.Error(err)
				}
			}
			started := make(chan context.Context, 1)
			release := make(chan struct{})
			finish := sync.OnceFunc(func() { close(release) })
			defer finish()
			const answer = "Response completed after goal was cleared."
			var remote *jsonrpc.Peer
			job, remote := registerPromptTestAgent(t, manager, session, func(ctx context.Context, req jsonrpc.Request) (json.RawMessage, *jsonrpc.Error) {
				if req.Method != "session/prompt" {
					return nil, jsonrpc.MethodNotFound(req.Method)
				}
				started <- ctx
				select {
				case <-release:
				case <-ctx.Done():
					return nil, jsonrpc.InternalError(ctx.Err().Error(), nil)
				}
				if err := remote.Notify(ctx, "session/update", map[string]any{
					"sessionId": "runtime-session",
					"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": answer}},
				}); err != nil {
					return nil, jsonrpc.InternalError(err.Error(), nil)
				}
				return json.RawMessage(`{"stopReason":"end_turn"}`), nil
			})
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			if _, err := manager.Send(ctx, SendRequest{Session: session.ID, Message: "Finish this response", GoalRequested: true}); err != nil {
				t.Fatal(err)
			}
			var runCtx context.Context
			select {
			case runCtx = <-started:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			goals := sessiongoal.New(store, manager.Events)
			if createGoal {
				if _, err := goals.Create(ctx, session.ID, sessiongoal.CreateInput{Objective: "Finish this response"}); err != nil {
					t.Fatal(err)
				}
			}
			sub := manager.Events.Subscribe(ctx, session.ID)
			if err := manager.ClearGoal(ctx, session.Slug); err != nil {
				t.Fatal(err)
			}
			_ = receiveGoalClear(t, ctx, sub)
			if runCtx.Err() != nil || job.Snapshot().State != StateRunning || job.Snapshot().GoalRequested {
				t.Fatalf("clearing goal interrupted response: %v, %+v", runCtx.Err(), job.Snapshot())
			}
			loaded, err := store.LoadSession(session.ID)
			if err != nil || loaded.Status != storage.StatusRunning || loaded.Goal != nil || loaded.Turn == nil || loaded.Turn.GoalRequested {
				t.Fatalf("cleared session = %+v, %v", loaded, err)
			}
			if _, err := goals.Create(ctx, session.ID, sessiongoal.CreateInput{Objective: "Late goal"}); !errors.Is(err, storage.ErrGoalNotRequested) {
				t.Fatalf("late create = %v", err)
			}
			finish()
			finished, err := manager.Wait(ctx, WaitRequest{Session: session.ID, Timeout: time.Second})
			if err != nil || finished.State != StateIdle || finished.Assistant != answer {
				t.Fatalf("response = %+v, %v", finished, err)
			}
			if _, err := manager.ContinueGoal(ctx, session.ID); !errors.Is(err, sessiongoal.ErrNoActiveGoal) {
				t.Fatalf("continued a cleared goal: %v", err)
			}
		})
	}
}

func TestGoalPromptUsesJazTools(t *testing.T) {
	input := freezeTurnPrompt(SendRequest{Message: "do the work", GoalRequested: true}, nil, nil).Input
	for _, required := range []string{"create_goal", "user explicitly provided", "Never estimate or invent one", "does not interrupt a turn already in progress"} {
		if !strings.Contains(input.Context.Text(), required) {
			t.Fatalf("goal context missing %q: %q", required, input.Context.Text())
		}
	}
	if input.Text != "do the work" || len(freezeTurnPrompt(SendRequest{Message: "do the work"}, nil, nil).Input.Context) != 0 {
		t.Fatalf("goal mode changed the user input: %+v", input)
	}
}

func TestCancelClearsPersistedGoal(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "codex-goal-cancel", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{Type: sessionevents.TypeGoalUpdate, Goal: activeGoalState("Stop should clear this", 10)}); err != nil {
		t.Fatal(err)
	}
	events := sessionevents.New()
	manager := NewManager(store, Config{}, nil)
	manager.Events = events
	manager.jobsByID[session.ID] = &jobState{Job: Job{ID: session.ID, Slug: session.Slug, ACPAgent: AgentCodex, ACPSession: "acp-session"}}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sub := events.Subscribe(ctx, session.ID)
	if _, err := manager.Cancel(ctx, session.ID); err != nil {
		t.Fatal(err)
	}
	_ = receiveGoalClear(t, ctx, sub)
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Goal != nil {
		t.Fatalf("session goal after cancel = %#v", loaded.Goal)
	}
}

func TestCancelStoredClearsPersistedGoal(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "codex-goal-stored-cancel", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{Type: sessionevents.TypeGoalUpdate, Goal: activeGoalState("Stop should clear after restart", 10)}); err != nil {
		t.Fatal(err)
	}
	events := sessionevents.New()
	manager := NewManager(store, Config{}, nil)
	manager.Events = events

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sub := events.Subscribe(ctx, session.ID)
	if _, err := manager.Cancel(ctx, session.ID); err != nil {
		t.Fatal(err)
	}
	_ = receiveGoalClear(t, ctx, sub)
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Goal != nil {
		t.Fatalf("session goal after stored cancel = %#v", loaded.Goal)
	}
}

func activeGoalState(objective string, tokensUsed int64) *goal.State {
	return &goal.State{
		Identity: goal.Identity{
			Objective: objective,
			Status:    goal.StatusActive,
		},
		Budget: goal.Budget{TokensUsed: tokensUsed},
	}
}

func receiveGoalClear(t *testing.T, ctx context.Context, sub <-chan sessionevents.Event) sessionevents.Event {
	t.Helper()
	for {
		select {
		case event := <-sub:
			if event.Type == sessionevents.TypeGoalClear {
				return event
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}
