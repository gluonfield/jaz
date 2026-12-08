package acp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/httpapi/agentsessions"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestManagerInputStartsFreshAgentAfterVoiceConversation(t *testing.T) {
	for _, agent := range []string{acp.AgentGrok, acp.AgentClaude, acp.AgentCodex} {
		t.Run(agent, func(t *testing.T) {
			store, err := sqlitestore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			cwd := t.TempDir()
			session, err := store.CreateSession(storage.CreateSession{
				Slug: "voice-first", Runtime: storage.RuntimeACP,
				RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Agent: agent, Cwd: cwd},
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := store.AppendSessionEvents(session.ID, sessionevents.Event{
				SessionID: session.ID, Type: sessionevents.TypeVoiceMessage,
				Voice: &sessionevents.VoiceMessage{ID: "speech", CallID: "call", Role: "user", Text: "Check disk space"},
			}); err != nil {
				t.Fatal(err)
			}
			manager := newFakeNamedAgentManagerWithOptions(t, store, cwd, agent, map[string]string{
				"JAZ_FAKE_ACP_EXPECT_PROMPT_CONTAINS": "User: Check disk space",
			}, "", "")
			t.Cleanup(manager.Close)
			mux := http.NewServeMux()
			mux.HandleFunc("POST /v1/sessions/{session}/agent/input", agentsessions.NewHandler(manager).Input)
			request := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+session.ID+"/agent/input", strings.NewReader(`{"message":"Check how much space my laptop has","contexts":[{"type":"voice","id":"call","request_id":"request","text":"User: Check disk space"}]}`))
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("voice input HTTP %d: %s", response.Code, response.Body.String())
			}
			job, err := manager.Wait(t.Context(), acp.WaitRequest{Session: session.ID, Timeout: 10 * time.Second})
			if err != nil || job.State != acp.StateIdle || job.Assistant != "hello from fake agent" {
				t.Fatalf("first agent result = %+v, %v", job, err)
			}
			stored, err := store.LoadSession(session.ID)
			if err != nil || stored.RuntimeRef.SessionID == "" || len(stored.QueuedMessages) != 0 {
				t.Fatalf("first agent session = %+v, %v", stored, err)
			}
			messages, err := store.LoadMessageRecords(session.ID)
			if err != nil || len(messages) != 1 {
				t.Fatalf("agent messages = %+v, %v", messages, err)
			}
			message := messages[0]
			if !message.FromUser || message.Content != "Check how much space my laptop has" || len(message.Blocks) != 2 {
				t.Fatalf("stored user message = %+v", message)
			}
			want := storage.Block{Type: storage.BlockTypeVoiceContext, ID: "call", RequestID: "request", Text: "User: Check disk space"}
			block := message.Blocks[0]
			if block.Type != want.Type || block.ID != want.ID || block.RequestID != want.RequestID || block.Text != want.Text {
				t.Fatalf("stored voice context = %+v, want %+v", block, want)
			}
		})
	}
}

func voiceTitleFixture(t *testing.T) (*sqlitestore.Store, *acp.Manager, storage.Session, acp.SteerRequest) {
	t.Helper()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	cwd := t.TempDir()
	session, err := store.CreateSession(storage.CreateSession{
		Slug: "voice-title", Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Agent: acp.AgentCodex, Cwd: cwd},
	})
	if err != nil {
		t.Fatal(err)
	}
	manager := newFakeNamedAgentManagerWithOptions(t, store, cwd, acp.AgentCodex, map[string]string{"JAZ_FAKE_ACP_ECHO_PROMPT_TITLE": "1"}, "", "")
	t.Cleanup(manager.Close)
	return store, manager, session, acp.SteerRequest{Session: session.ID, Message: "Check disk space", Contexts: []storage.MessageContext{
		{Type: storage.ContextTypeVoice, ID: "call", RequestID: "handoff", Text: "User: Hola"},
	}}
}

func TestVoiceInputTitlesANewThreadFromTheSpokenRequest(t *testing.T) {
	store, manager, session, request := voiceTitleFixture(t)
	manager.ThreadStarted = (&server.Server{Store: store, ACP: manager}).TitleThread
	if _, err := manager.Input(t.Context(), request); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		stored, err := store.LoadSession(session.ID)
		if err != nil {
			t.Fatal(err)
		}
		if stored.TitleLocked && stored.Title == "hello from fake agent" {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("title = %q locked=%v, want generated title", stored.Title, stored.TitleLocked)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestAgentTitleEchoingAVoicePromptDoesNotNameTheThread(t *testing.T) {
	store, manager, session, request := voiceTitleFixture(t)
	if _, err := manager.Input(t.Context(), request); err != nil {
		t.Fatal(err)
	}
	job, err := manager.Wait(t.Context(), acp.WaitRequest{Session: session.ID, Timeout: 10 * time.Second})
	if err != nil || job.State != acp.StateIdle {
		t.Fatalf("voice turn = %+v, %v", job, err)
	}
	stored, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored.Title, "message_context") {
		t.Fatalf("title = %q", stored.Title)
	}
}

func TestManagerInputRejectsUnsupportedSteeringWithoutQueueOrCancel(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := newFakeAgentManager(t, store, t.TempDir(), nil)
	t.Cleanup(manager.Close)
	spawned, err := manager.Spawn(t.Context(), acp.SpawnRequest{ACPAgent: "fake", Slug: "unsupported"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = manager.Cancel(context.Background(), spawned.SessionID)
	})
	if _, err := manager.Input(t.Context(), acp.SteerRequest{Session: spawned.SessionID, Message: "block until cancelled"}); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Input(t.Context(), acp.SteerRequest{Session: spawned.SessionID, Message: "follow-up"}); !errors.Is(err, acp.ErrSteeringUnsupported) {
		t.Fatalf("follow-up error = %v", err)
	}
	stored, err := store.LoadSession(spawned.SessionID)
	if err != nil || stored.Status != storage.StatusRunning || len(stored.QueuedMessages) != 0 {
		t.Fatalf("unsupported steering changed active work = %+v, %v", stored, err)
	}
	messages, err := store.LoadMessages(spawned.SessionID)
	if err != nil || len(messages) != 1 {
		t.Fatalf("unaccepted follow-up persisted = %+v, %v", messages, err)
	}
}

func TestManagerAdmissionWaitsForCompletionCallback(t *testing.T) {
	for _, input := range []bool{false, true} {
		name := "send"
		if input {
			name = "input"
		}
		t.Run(name, func(t *testing.T) {
			store, err := jsonstore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			manager := newFakeAgentManager(t, store, t.TempDir(), nil)
			t.Cleanup(manager.Close)
			entered, release := make(chan struct{}), make(chan struct{})
			var complete, released sync.Once
			t.Cleanup(func() {
				released.Do(func() { close(release) })
			})
			manager.TurnFinished = func(_ context.Context, _ acp.Job) {
				complete.Do(func() {
					close(entered)
					<-release
				})
			}
			spawned, err := manager.Spawn(t.Context(), acp.SpawnRequest{ACPAgent: "fake", Slug: "completion-order"})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := manager.Input(t.Context(), acp.SteerRequest{Session: spawned.SessionID, Message: "first"}); err != nil {
				t.Fatal(err)
			}
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("first turn did not reach its completion callback")
			}
			send := func(ctx context.Context) error {
				if input {
					_, err := manager.Input(ctx, acp.SteerRequest{Session: spawned.SessionID, Message: "next"})
					return err
				}
				_, err := manager.Send(ctx, acp.SendRequest{Session: spawned.SessionID, Message: "next"})
				return err
			}
			ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
			defer cancel()
			if err := send(ctx); !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("next turn admitted before completion persistence finished: %v", err)
			}
			messages, err := store.LoadMessages(spawned.SessionID)
			if err != nil || len(messages) != 1 {
				t.Fatalf("cancelled admission persisted = %+v, %v", messages, err)
			}
			released.Do(func() { close(release) })
			if err := send(t.Context()); err != nil {
				t.Fatal(err)
			}
			job, err := manager.Wait(t.Context(), acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second})
			if err != nil || job.State != acp.StateIdle || job.Assistant != "hello from fake agent" {
				t.Fatalf("next turn result = %+v, %v", job, err)
			}
		})
	}
}

func TestManagerInputPreservesRunningPlanModeTurnAndInterruptReplacesIt(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{
		"JAZ_FAKE_ACP_NATIVE_STEERING": "1",
		"JAZ_FAKE_ACP_UNIQUE_SESSION":  "1",
	})
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "voice-plan", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{
		Session: thread.ID, Message: "Draft plan: block until cancelled", PlanRequested: true, Completion: acp.CompletionAsync, FromUser: true,
	}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)

	// Spoken follow-up without plan_requested steers into the running plan-mode turn without cancelling it.
	if _, err := jaz.manager.Input(jaz.ctx, acp.SteerRequest{
		Session: thread.ID, Message: "Include rollback notes", FromUser: true,
		Contexts: []storage.MessageContext{{Type: storage.ContextTypeVoice, ID: "call", RequestID: "plan-steer", Text: "User: Include rollback notes"}},
	}); err != nil {
		t.Fatalf("spoken steer into running plan turn failed: %v", err)
	}
	jaz.idle(thread.ID)
	raw, err := os.ReadFile(filepath.Join(root, "requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"method":"session/cancel"`) {
		t.Fatalf("spoken steer cancelled the running plan-mode turn: %s", raw)
	}

	// Running writable turn rejects spoken plan_requested=true without cancelling.
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{
		Session: thread.ID, Message: "Apply edits: block until cancelled", Completion: acp.CompletionAsync, FromUser: true,
	}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	if _, err := jaz.manager.Input(jaz.ctx, acp.SteerRequest{
		Session: thread.ID, Message: "Switch to plan mode", PlanRequested: true, FromUser: true,
	}); err == nil || !strings.Contains(err.Error(), "cannot switch a running turn") {
		t.Fatalf("expected plan change rejection, got %v", err)
	}
	raw, err = os.ReadFile(filepath.Join(root, "requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"method":"session/cancel"`) {
		t.Fatalf("rejected plan switch cancelled the running turn: %s", raw)
	}

	// Explicit Interrupt cancels the active turn and starts a fresh plan-mode turn.
	if _, err := jaz.manager.Interrupt(jaz.ctx, acp.SendRequest{
		Session: thread.ID, Message: "Stop and plan instead", PlanRequested: true, FromUser: true,
		Contexts: []storage.MessageContext{{Type: storage.ContextTypeVoice, ID: "call", RequestID: "plan-interrupt", Text: "User: Stop and plan instead"}},
	}); err != nil {
		t.Fatalf("interrupt failed: %v", err)
	}
	jaz.idle(thread.ID)
	raw, err = os.ReadFile(filepath.Join(root, "requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"method":"session/cancel"`) {
		t.Fatalf("explicit interrupt did not cancel the active turn: %s", raw)
	}
	status, err := jaz.manager.Status(thread.ID)
	if err != nil || status.Modes.CurrentModeID != "plan" {
		t.Fatalf("interrupted turn lost plan mode: %+v, %v", status.Modes, err)
	}

	// Interrupt carrying only ClientRequestID (no voice context) is idempotent on retry
	// and never cancels its own running replacement turn.
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{
		Session: thread.ID, Message: "Work before client_request_id interrupt: block until cancelled", Completion: acp.CompletionAsync, FromUser: true,
	}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	interruptReq := acp.SendRequest{
		Session:         thread.ID,
		Message:         "Replacement turn: block until cancelled",
		ClientRequestID: "client-only-interrupt-1",
		FromUser:        true,
	}
	if _, err := jaz.manager.Interrupt(jaz.ctx, interruptReq); err != nil {
		t.Fatalf("client_request_id interrupt failed: %v", err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	rawBeforeRetry, err := os.ReadFile(filepath.Join(root, "requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	cancelsBeforeRetry := strings.Count(string(rawBeforeRetry), `"method":"session/cancel"`)
	if _, err := jaz.manager.Interrupt(jaz.ctx, interruptReq); err != nil {
		t.Fatalf("client_request_id interrupt retry failed: %v", err)
	}
	rawAfterRetry, err := os.ReadFile(filepath.Join(root, "requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Count(string(rawAfterRetry), `"method":"session/cancel"`); got != cancelsBeforeRetry {
		t.Fatalf("retried client_request_id interrupt cancelled its own replacement turn: cancels %d -> %d", cancelsBeforeRetry, got)
	}

	// Direct ACP.Steer with ClientRequestID deduplicates exact retries without double-applying.
	directSteerReq := acp.SteerRequest{
		Session:         thread.ID,
		Message:         "Direct steer once only",
		ClientRequestID: "direct-steer-dedupe-1",
		FromUser:        true,
	}
	if _, err := jaz.manager.Steer(jaz.ctx, directSteerReq); err != nil {
		t.Fatalf("first direct steer failed: %v", err)
	}
	jaz.idle(thread.ID)
	if _, err := jaz.manager.Steer(jaz.ctx, directSteerReq); err != nil {
		t.Fatalf("retried direct steer failed: %v", err)
	}
	records, err := jaz.store.LoadMessageRecords(thread.ID)
	if err != nil {
		t.Fatal(err)
	}
	directSteerCount := 0
	for _, rec := range records {
		if rec.Role == "user" && rec.Content == "Direct steer once only" {
			directSteerCount++
		}
	}
	if directSteerCount != 1 {
		t.Fatalf("expected direct ACP.Steer retry to persist once, got %d", directSteerCount)
	}
	_, _ = jaz.manager.Cancel(jaz.ctx, thread.ID)
	jaz.idle(thread.ID)
}
