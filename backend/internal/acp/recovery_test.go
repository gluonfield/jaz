package acp_test

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/sessionrecovery"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

type missingTranscriptStore struct{ acp.Store }

func (s missingTranscriptStore) AppendSessionEvents(string, ...sessionevents.Event) error {
	return nil
}

func TestResumeInterruptedTurnPreservesProviderSessionAndIntent(t *testing.T) {
	for _, agent := range []string{acp.AgentCodex, acp.AgentClaude} {
		for _, kind := range []string{"chat", "plan", "goal", "steered_goal", "native_steer", "compact", "steered_compact"} {
			t.Run(agent+"/"+kind, func(t *testing.T) {
				store, err := sqlitestore.New(t.TempDir())
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = store.Close() })
				root := t.TempDir()
				planConfig := "0"
				if agent == acp.AgentCodex {
					planConfig = "1"
				}
				env := map[string]string{
					"JAZ_FAKE_ACP_BLOCK_PROMPT":    "1",
					"JAZ_FAKE_ACP_PROMPT_QUEUEING": "1",
					"JAZ_FAKE_ACP_PLAN_CONFIG":     planConfig,
					"JAZ_FAKE_ACP_SET_CONFIG":      "1",
				}
				if kind == "native_steer" {
					env["JAZ_FAKE_ACP_PROMPT_QUEUEING"] = "0"
					env["JAZ_FAKE_ACP_NATIVE_STEERING"] = "1"
					env["JAZ_FAKE_ACP_NATIVE_STEER_HOLD"] = filepath.Join(root, "steer-hold")
					env["JAZ_FAKE_ACP_REQUEST_LOG"] = filepath.Join(root, "native-requests.jsonl")
					if err := os.WriteFile(env["JAZ_FAKE_ACP_NATIVE_STEER_HOLD"], nil, 0o600); err != nil {
						t.Fatal(err)
					}
				}
				if kind == "steered_compact" {
					env["JAZ_FAKE_ACP_UNREAD_PROMPT"] = "work to resume"
				}
				first := newFakeNamedAgentManagerWithOptions(t, missingTranscriptStore{Store: store}, root, agent, env, "", "")
				t.Cleanup(first.Close)
				ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
				defer cancel()
				spawned, err := first.Spawn(ctx, acp.SpawnRequest{ACPAgent: agent, Slug: "restart-" + kind})
				if err != nil {
					t.Fatal(err)
				}
				if kind == "compact" || kind == "steered_compact" {
					_, err = first.Compact(ctx, acp.CompactRequest{Session: spawned.SessionID})
				} else {
					_, err = first.Send(ctx, acp.SendRequest{
						Session: spawned.SessionID, Message: "work to resume", PlanRequested: kind == "plan",
						GoalRequested: kind == "goal",
					})
				}
				if err != nil {
					t.Fatal(err)
				}
				for {
					job, err := first.Status(spawned.SessionID)
					if err != nil {
						t.Fatal(err)
					}
					if len(job.ToolCalls) > 0 {
						break
					}
					select {
					case <-ctx.Done():
						t.Fatal("provider did not start its blocking tool")
					case <-time.After(10 * time.Millisecond):
					}
				}
				if kind == "steered_goal" || kind == "native_steer" || kind == "steered_compact" {
					if _, err := first.Steer(ctx, acp.SteerRequest{Session: spawned.SessionID, Message: "work to resume", GoalRequested: kind == "steered_goal"}); err != nil {
						t.Fatal(err)
					}
				}
				if kind == "native_steer" {
					for {
						requests, _ := os.ReadFile(env["JAZ_FAKE_ACP_REQUEST_LOG"])
						if strings.Contains(string(requests), `"method":"_session/steering"`) {
							break
						}
						select {
						case <-ctx.Done():
							t.Fatal("native steer never reached the agent")
						case <-time.After(time.Millisecond):
						}
					}
				}
				first.Close()
				stored, err := store.LoadSession(spawned.SessionID)
				if err != nil || stored.Status != storage.StatusInterrupted || stored.RuntimeRef.SessionID != "fake-session" {
					t.Fatalf("shutdown session = %+v, %v", stored, err)
				}
				goalRequested := kind == "goal" || kind == "steered_goal"
				if stored.Turn == nil || stored.Turn.PlanRequested != (kind == "plan") || stored.Turn.GoalRequested != goalRequested {
					t.Fatalf("interrupted turn settings = %+v", stored.Turn)
				}
				storedSteers := stored.Turn.Steers
				origin := stored.Turn.StartedAt
				if kind == "compact" || kind == "steered_compact" {
					stored.Turn.ContinuationOf = origin.Add(-time.Second)
					if err := store.StartSessionTurn(stored.ID, *stored.Turn); err != nil {
						t.Fatal(err)
					}
					if err := store.UpdateSessionStatus(stored.ID, storage.StatusInterrupted, "", time.Time{}); err != nil {
						t.Fatal(err)
					}
					origin = time.Time{}
				}
				events, err := store.LoadSessionEvents(spawned.SessionID)
				if err != nil || len(events) != 0 {
					t.Fatalf("expected unavailable transcript, events = %d, err = %v", len(events), err)
				}
				requestLog := filepath.Join(root, "resumed-requests.jsonl")
				second := newFakeNamedAgentManagerWithOptions(t, store, root, agent, map[string]string{
					"JAZ_FAKE_ACP_REQUEST_LOG": requestLog,
					"JAZ_FAKE_ACP_PLAN_CONFIG": planConfig,
					"JAZ_FAKE_ACP_SET_CONFIG":  "1",
					"JAZ_FAKE_ACP_RESUME":      "1",
				}, "", "")
				t.Cleanup(second.Close)
				locks := sessionlock.New()
				bus := sessionevents.New()
				handler := &server.Server{Store: store, ACP: second, Locks: locks, Events: bus}
				ended := make(chan time.Time, 1)
				second.TurnFinished = func(ctx context.Context, job acp.Job) {
					current, err := store.LoadSession(job.ID)
					if err != nil || current.Turn == nil {
						t.Errorf("missing completed turn: %+v %v", current.Turn, err)
						ended <- time.Time{}
					} else {
						ended <- current.Turn.ContinuationOf
					}
					handler.HandleACPTurnFinished(ctx, job)
				}
				if err := sessionrecovery.Resume(ctx, store, handler, locks, bus, log.New(io.Discard)); err != nil {
					t.Fatal(err)
				}
				job, err := second.Wait(ctx, acp.WaitRequest{Session: spawned.SessionID})
				if err != nil || job.State != acp.StateIdle || job.ACPSession != "fake-session" {
					t.Fatalf("resumed job = %+v, %v", job, err)
				}
				if actual := <-ended; !actual.Equal(origin) {
					t.Fatalf("recovered origin=%v; want %v", actual, origin)
				}
				stored, err = store.LoadSession(spawned.SessionID)
				if err != nil || stored.Status != storage.StatusIdle || stored.Error != "" || stored.Turn != nil {
					t.Fatalf("completed recovery session = %+v, %v", stored, err)
				}
				if kind == "plan" && len(job.Plan) == 0 {
					t.Fatal("interrupted planning resumed in execution mode")
				}
				requests, err := os.ReadFile(requestLog)
				if err != nil {
					t.Fatal(err)
				}
				if strings.Count(string(requests), `"method":"session/resume"`) != 1 || strings.Contains(string(requests), `"method":"session/new"`) {
					t.Fatalf("provider session was not restored exactly once: %s", requests)
				}
				wantPrompts := 1
				if kind != "steered_compact" {
					wantPrompts += len(storedSteers)
				}
				if got := strings.Count(string(requests), `"method":"session/prompt"`); got != wantPrompts {
					t.Fatalf("sent %d prompts, want %d: %s", got, wantPrompts, requests)
				}
				if kind == "compact" && !strings.Contains(string(requests), `"text":"/compact"`) {
					t.Fatalf("compaction was not resumed: %s", requests)
				}
				if kind == "steered_compact" && !strings.Contains(string(requests), `"text":"work to resume"}`) {
					t.Fatalf("the steer the compaction held back was not sent alone: %s", requests)
				}
				if goalRequested && !strings.Contains(string(requests), `create_goal`) {
					t.Fatalf("goal mode was not resumed: %s", requests)
				}
				messages, err := store.LoadMessageRecords(spawned.SessionID)
				if err != nil {
					t.Fatal(err)
				}
				userCount := 0
				for _, message := range messages {
					if message.Role == "user" {
						userCount++
						if message.Content != "work to resume" {
							t.Fatalf("synthetic transcript message: %+v", message)
						}
					}
				}
				wantUsers := 1
				if kind == "compact" {
					wantUsers = 0
				} else if kind == "steered_goal" || kind == "native_steer" {
					wantUsers = 2
				}
				if userCount != wantUsers {
					t.Fatalf("user message count = %d, want %d", userCount, wantUsers)
				}
			})
		}
	}
}

func TestRecoveryDoesNotReplaceMissingProviderSession(t *testing.T) {
	for _, providerID := range []string{"", "missing-session"} {
		t.Run("id="+providerID, func(t *testing.T) {
			store, err := sqlitestore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			root := t.TempDir()
			requestLog := filepath.Join(root, "requests.jsonl")
			manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentCodex, map[string]string{
				"JAZ_FAKE_ACP_REQUEST_LOG": requestLog,
			}, "", "")
			t.Cleanup(manager.Close)
			session, err := store.CreateSession(storage.CreateSession{
				Slug: "missing-provider", RuntimeRef: &storage.RuntimeRef{Agent: acp.AgentCodex, SessionID: providerID, Cwd: root},
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := manager.ResumeInterruptedTurn(t.Context(), session.ID); err == nil {
				t.Fatal("recovery succeeded without the original provider session")
			}
			requests, err := os.ReadFile(requestLog)
			if err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			if strings.Contains(string(requests), `"method":"session/new"`) || strings.Contains(string(requests), `"method":"session/prompt"`) {
				t.Fatalf("recovery created or prompted a replacement: %s", requests)
			}
		})
	}
}

func TestRestartContinuesATurnReservedBeforeACPPreparedItsPrompt(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "reserved", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	sendAndWait(t, jaz.ctx, jaz.manager, thread.ID, "hello")
	jaz.idle(thread.ID)
	jaz.manager.Close()
	claimed, err := store.ClaimTurn(thread.ID, storage.Turn{})
	if err != nil || !claimed {
		t.Fatalf("could not reserve HTTP turn: %t, %v", claimed, err)
	}
	if err := store.UpdateSessionStatus(thread.ID, storage.StatusInterrupted, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	jaz = jaz.restart(nil)
	jaz.idle(thread.ID)
	if got := jaz.promptsContaining(continuation); got != 1 {
		t.Fatalf("reserved turn continued %d times, want once", got)
	}
	if thread := jaz.session(thread.ID); thread.Turn != nil || thread.Error != "" {
		t.Fatalf("reserved turn did not recover: %+v", thread)
	}
}
