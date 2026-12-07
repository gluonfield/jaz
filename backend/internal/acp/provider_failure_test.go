package acp_test

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

const continuation = "Continue from where you left off"

func startFailingJaz(t *testing.T, delays ...time.Duration) *jazProcess {
	t.Helper()
	acp.SetProviderRetryDelays(t, delays...)
	store, root := newTestStore(t)
	env := failingProvider(root)
	// Codex steers a running turn natively.
	env["JAZ_FAKE_ACP_NATIVE_STEERING"] = "1"
	return startJaz(t, testContext(t), store, root, env)
}

// failingProvider is the agent environment whose prompts can start a run of
// provider failures that outlasts a restart.
func failingProvider(root string) map[string]string {
	return map[string]string{"JAZ_FAKE_ACP_FAILURE_FILE": filepath.Join(root, "failures")}
}

func (p *jazProcess) status(thread string) acp.Job {
	p.t.Helper()
	job, err := p.manager.Status(thread)
	if err != nil {
		p.t.Fatal(err)
	}
	return job
}

func (p *jazProcess) session(thread string) storage.Session {
	p.t.Helper()
	session, err := p.store.LoadSession(thread)
	if err != nil {
		p.t.Fatal(err)
	}
	return session
}

// The 09:00 routine whose provider was at capacity: Jaz goes on with the
// same conversation until the provider answers, and the run ends ok.
func TestARoutineTurnTheProviderFailsContinuesUntilItAnswers(t *testing.T) {
	jaz := startFailingJaz(t, time.Millisecond, time.Millisecond, time.Millisecond)
	bot := jaz.bot("Events")
	routine := jaz.routine(loops.CreateLoop{Name: "Table", Prompt: "send today's table provider fails 2 overloaded", BotID: bot.ID, Thread: loops.ThreadMain})
	run, err := jaz.loops.RunNow(jaz.ctx, routine.ID)
	if err != nil {
		t.Fatal(err)
	}

	jaz.waitRun(run.ID, loops.RunStatusOK)
	// The run closes before its turn does.
	jaz.eventually("the bot's turn ending", func() bool { return jaz.session(bot.ID).Turn == nil })
	prompts := jaz.prompts()
	if len(prompts) != 3 || jaz.promptsContaining("provider fails") != 1 || jaz.promptsContaining(continuation) != 2 {
		t.Fatalf("prompts = %q, want the routine once and two continuations", prompts)
	}
	if session := jaz.session(bot.ID); session.Status != storage.StatusIdle || session.Error != "" {
		t.Fatalf("bot after the answer = %s %q", session.Status, session.Error)
	}
	events, err := jaz.store.LoadSessionEvents(bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	var notices []string
	for _, event := range events {
		if event.ACP != nil && strings.Contains(event.ACP.Error, "Retrying in") {
			notices = append(notices, event.ACP.Error)
		}
	}
	if len(notices) != 2 || !strings.HasPrefix(notices[0], "Selected model is at capacity.") || !strings.HasSuffix(notices[1], "(2 of 3).") {
		t.Fatalf("transcript retry notices = %q", notices)
	}
}

// A capacity failure after the provider retried only its connection, after
// the turn recovered from an earlier retried overload, or while only a side
// chat was retrying, is one the provider did not retry, so Jaz does.
func TestAFailureTheProviderDidNotRetryIsRetried(t *testing.T) {
	for _, kind := range []string{"reconnected", "recovered", "sidechat"} {
		t.Run(kind, func(t *testing.T) {
			jaz := startFailingJaz(t, time.Millisecond)
			thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: jaz.root})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "plan the trip provider fails 1 " + kind, Completion: acp.CompletionAsync}); err != nil {
				t.Fatal(err)
			}

			jaz.eventually("the turn ending", func() bool { return jaz.session(thread.ID).Turn == nil })
			if session := jaz.session(thread.ID); session.Status != storage.StatusIdle || jaz.promptsContaining(continuation) != 1 {
				t.Fatalf("thread = %s %q, prompts = %q; want one continuation and an answer", session.Status, session.Error, jaz.prompts())
			}
		})
	}
}

// Antigravity gives up on a turn with the reason as its last message and a
// plain end_turn. Jaz goes on with a turn whose model connection kept
// dropping until the model answers, fails one Vertex AI rejected at once, and
// shows the reason as the turn's error, never as its answer.
func TestAnAntigravityTurnItGaveUpOnIsRetriedOnlyWhenRetryCanHelp(t *testing.T) {
	for _, tc := range []struct {
		kind          string
		continuations int
		status        string
		error         string
	}{
		{kind: "2 disconnected", continuations: 2, status: storage.StatusIdle},
		{kind: "1 invalid", status: storage.StatusError, error: "Unable to submit request because"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			acp.SetProviderRetryDelays(t, time.Millisecond, time.Millisecond, time.Millisecond)
			store, root := newTestStore(t)
			jaz := startJazAgent(t, testContext(t), store, root, acp.AgentAntigravity, failingProvider(root))
			thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: jaz.root})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "plan the trip provider fails " + tc.kind, Completion: acp.CompletionAsync}); err != nil {
				t.Fatal(err)
			}

			jaz.eventually("the turn ending", func() bool { return jaz.session(thread.ID).Turn == nil })
			session := jaz.session(thread.ID)
			if session.Status != tc.status || !strings.HasPrefix(session.Error, tc.error) || jaz.promptsContaining(continuation) != tc.continuations {
				t.Fatalf("thread = %s %q, prompts = %q", session.Status, session.Error, jaz.prompts())
			}
			events, err := jaz.store.LoadSessionEvents(thread.ID)
			if err != nil {
				t.Fatal(err)
			}
			for _, event := range events {
				if strings.Contains(event.Content, "⚠") {
					t.Fatalf("transcript shows the failure as an answer: %q", event.Content)
				}
			}
		})
	}
}

// A failure that outlasts every retry ends the turn as failed: the run closes
// as an error with the provider's reason.
func TestARoutineTurnTheProviderKeepsFailingClosesItsRunAsAnError(t *testing.T) {
	jaz := startFailingJaz(t, time.Millisecond, time.Millisecond, time.Millisecond)
	bot := jaz.bot("Events")
	routine := jaz.routine(loops.CreateLoop{Name: "Table", Prompt: "send today's table provider fails 9 overloaded", BotID: bot.ID, Thread: loops.ThreadMain})
	run, err := jaz.loops.RunNow(jaz.ctx, routine.ID)
	if err != nil {
		t.Fatal(err)
	}

	failed := jaz.waitRun(run.ID, loops.RunStatusError)
	if !strings.HasPrefix(failed.Error, "Selected model is at capacity.") || jaz.promptsContaining(continuation) != 3 {
		t.Fatalf("run = %+v, prompts = %q; want three continuations, then the provider's reason", failed, jaz.prompts())
	}
	jaz.eventually("the bot's turn ending", func() bool { return jaz.session(bot.ID).Turn == nil })
	if session := jaz.session(bot.ID); session.Status != storage.StatusError || !strings.HasPrefix(session.Error, "Selected model is at capacity.") {
		t.Fatalf("bot after the failed turn = %s %q", session.Status, session.Error)
	}
}

// Failures the provider says a retry cannot fix, or that it already retried
// itself, reach the bot that started the work as failed at once.
func TestAWorkerTurnEndedByAFailureNotToRetryReportsFailedToItsBot(t *testing.T) {
	for _, kind := range []string{"rejected", "retried", "throttled", "noticed"} {
		t.Run(kind, func(t *testing.T) {
			jaz := startFailingJaz(t, time.Millisecond, time.Millisecond, time.Millisecond)
			bot := jaz.newBot("Gimli")
			jaz.write(bot.ID, "hello")
			worker, err := jaz.manager.Spawn(jaz.ctx, acp.SpawnRequest{ParentID: bot.ID, Slug: "worker", Commitment: owe(t, jaz.store, bot.ID)})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: worker.SessionID, Message: "build it provider fails 1 " + kind, Completion: acp.CompletionAsync, ParentVisible: true}); err != nil {
				t.Fatal(err)
			}

			jaz.eventually("the worker's turn ending", func() bool { return jaz.session(worker.SessionID).Turn == nil })
			if got := jaz.promptsContaining(continuation); got != 0 {
				t.Fatalf("a failure not to retry was continued %d times", got)
			}
			if session := jaz.session(worker.SessionID); session.Status != storage.StatusError || session.Error == "" {
				t.Fatalf("worker = %s %q", session.Status, session.Error)
			}
			jaz.eventually("the bot hearing of the failure", func() bool { return jaz.promptsContaining("completed a turn with state failed") == 1 })
			jaz.eventually("the bot finishing its follow-up turns", func() bool {
				session := jaz.session(bot.ID)
				return session.Status == storage.StatusIdle && len(session.QueuedMessages) == 0 && jaz.finishing.Load() == 0
			})
		})
	}
}

// Stopping a turn that waits to retry ends it at once without a continuation;
// steering it meanwhile is refused at once, so the server queues the message,
// which runs once the stop ends the turn.
func TestStoppingATurnWaitingToRetryEndsItWithoutAContinuation(t *testing.T) {
	jaz := startFailingJaz(t, time.Hour)
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: jaz.root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "plan the trip provider fails 1 overloaded", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	jaz.eventually("the turn waiting to retry", func() bool { return strings.Contains(jaz.status(thread.ID).Error, "Retrying in") })
	if job := jaz.status(thread.ID); job.State != acp.StateRunning {
		t.Fatalf("a turn waiting to retry = %s", job.State)
	}
	if _, err := jaz.manager.Steer(jaz.ctx, acp.SteerRequest{Session: thread.ID, Message: "also book the hotel"}); !errors.Is(err, acp.ErrSteeringUnsupported) {
		t.Fatalf("steering a turn waiting to retry = %v, want it queued instead", err)
	}
	jaz.queueUser(thread.ID, `{"text":"also book the hotel"}`)

	started := time.Now()
	_, err = jaz.manager.Cancel(jaz.ctx, thread.ID)
	if err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Fatalf("stop took %s, want it to end the retry wait at once", elapsed)
	}
	jaz.idle(thread.ID)
	if prompts := jaz.prompts(); len(prompts) != 2 || !strings.Contains(prompts[1], "also book the hotel") {
		t.Fatalf("prompts = %q, want the failed one, then the queued message", prompts)
	}
}

// A native steer answers once the turn it joined ends; when a provider
// failure ended that turn, the turn failed.
func TestATurnANativeSteerJoinedEndsAsTheProviderFailureReports(t *testing.T) {
	jaz := startFailingJaz(t, time.Millisecond)
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: jaz.root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "block until cancelled", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	if _, err := jaz.manager.Steer(jaz.ctx, acp.SteerRequest{Session: thread.ID, Message: "and the hotel provider fails 1 rejected"}); err != nil {
		t.Fatal(err)
	}

	jaz.eventually("the turn ending", func() bool { return jaz.session(thread.ID).Turn == nil })
	if session := jaz.session(thread.ID); session.Status != storage.StatusError || session.Error != "The requested model is not supported." {
		t.Fatalf("thread after the steered turn failed = %s %q", session.Status, session.Error)
	}
}

// A prompt response confirms even a no-output capacity failure; restart keeps
// the retries the turn already used.
func TestRestartWhileATurnWaitsToRetryResumesItWithItsRetriesUsed(t *testing.T) {
	for _, kind := range []string{"recovered", "overloaded"} {
		t.Run(kind, func(t *testing.T) {
			jaz := startFailingJaz(t, time.Millisecond, time.Hour, time.Millisecond)
			bot := jaz.bot("Events")
			routine := jaz.routine(loops.CreateLoop{Name: "Table", Prompt: "send today's table provider fails 9 " + kind, BotID: bot.ID, Thread: loops.ThreadMain})
			run, err := jaz.loops.RunNow(jaz.ctx, routine.ID)
			if err != nil {
				t.Fatal(err)
			}
			jaz.eventually("the second wait", func() bool { return strings.HasSuffix(jaz.status(bot.ID).Error, "(2 of 3).") })
			if turn := jaz.session(bot.ID).Turn; turn == nil || turn.Prompt == nil || turn.Prompt.State != storage.PromptConfirmed {
				t.Fatalf("retry fixture never confirmed its input: %+v", turn)
			}

			jaz = jaz.restart(failingProvider(jaz.root))
			failed := jaz.waitRun(run.ID, loops.RunStatusError)
			if !strings.HasPrefix(failed.Error, "Selected model is at capacity.") || jaz.promptsContaining(continuation) != 3 {
				t.Fatalf("run = %+v, prompts = %q; want the resume to use the last retry", failed, jaz.prompts())
			}
		})
	}
}

// A run that closed as an error before its turn's bookkeeping ran finishes
// the turn as failed after a restart.
func TestRestartAfterARunClosedAsAnErrorFinishesItsTurnAsFailed(t *testing.T) {
	store, root := newTestStore(t)
	ctx := testContext(t)
	jaz := startJaz(t, ctx, store, root, map[string]string{})
	bot := jaz.bot("Gimli")
	routine := jaz.routine(loops.CreateLoop{Name: "Report", Prompt: "write the report until released", BotID: bot.ID})
	run, err := jaz.loops.RunNow(ctx, routine.ID)
	if err != nil {
		t.Fatal(err)
	}
	child := jaz.waitRun(run.ID, loops.RunStatusRunning).ThreadID
	waitForBlockingTool(t, ctx, jaz.manager, child)
	// Jaz dies after the run closes and before the turn's own bookkeeping.
	jaz.manager.TurnFinished = func(context.Context, acp.Job) {
		_ = jaz.loops.Finish(run.ID, loops.RunStatusError, "Selected model is at capacity.", false)
	}
	jaz.release()
	jaz.waitRun(run.ID, loops.RunStatusError)
	jaz.manager.Close()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	jaz = startJaz(t, ctx, store, root, map[string]string{"JAZ_FAKE_ACP_RESUME": "1"})
	jaz.recover()
	jaz.eventually("the child's turn closing as failed", func() bool {
		session, err := store.LoadSession(child)
		return err == nil && session.Turn == nil && session.Status == storage.StatusError && session.Error == "Selected model is at capacity."
	})
}

// A notice the provider sends while it works shows in the answer, as the
// "Warning:" line agents write for clients that do not ask for failure
// records.
func TestAProviderNoticeShowsInTheTurnsAnswer(t *testing.T) {
	jaz := startFailingJaz(t, time.Millisecond)
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: jaz.root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "hello provider notice Model metadata not found.", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	jaz.eventually("the answer", func() bool { return jaz.session(thread.ID).Status == storage.StatusIdle })
	events, err := jaz.store.LoadSessionEvents(thread.ID)
	if err != nil {
		t.Fatal(err)
	}
	var answer string
	for _, event := range events {
		answer += event.Content
	}
	if !strings.HasPrefix(answer, "Warning: Model metadata not found.\n\nhello from fake agent") {
		t.Fatalf("answer = %q, want the notice before it", answer)
	}
}

// unrecordedRetries is storage that cannot record a turn's retries.
type unrecordedRetries struct {
	*sqlitestore.Store
}

func (unrecordedRetries) SetTurnRetries(string, int) error {
	return errors.New("disk full")
}

// A retry Jaz cannot record would let a restart retry the turn again, so the
// turn fails instead of waiting to retry.
func TestATurnWhoseRetryCannotBeRecordedFails(t *testing.T) {
	acp.SetProviderRetryDelays(t, time.Millisecond)
	store, root := newTestStore(t)
	env := failingProvider(root)
	env["JAZ_FAKE_ACP_REQUEST_LOG"] = filepath.Join(root, "requests.jsonl")
	manager := newFakeNamedAgentManagerWithOptions(t, unrecordedRetries{store}, root, acp.AgentCodex, env, "", "")
	t.Cleanup(manager.Close)
	ctx := testContext(t)
	thread, err := manager.CreateSession(ctx, acp.SpawnRequest{Slug: "chat", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Send(ctx, acp.SendRequest{Session: thread.ID, Message: "plan the trip provider fails 1 overloaded", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}

	job, err := manager.Wait(ctx, acp.WaitRequest{Session: thread.ID, Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	jaz := &jazProcess{t: t, root: root}
	if job.State != acp.StateFailed || !strings.HasPrefix(job.Error, "Selected model is at capacity.") || jaz.promptsContaining(continuation) != 0 {
		t.Fatalf("turn = %s %q, prompts = %q; want it failed without a continuation", job.State, job.Error, jaz.prompts())
	}
}

// Once the continuation goes out, the thread no longer shows the failure it
// retries.
func TestAContinuationClearsTheRetryNotice(t *testing.T) {
	acp.SetProviderRetryDelays(t, time.Millisecond)
	store, root := newTestStore(t)
	env := failingProvider(root)
	env["JAZ_FAKE_ACP_HOLD_TEXT"] = continuation
	jaz := startJaz(t, testContext(t), store, root, env)
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "plan the trip provider fails 1 overloaded", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)

	events, err := store.LoadSessionEvents(thread.ID)
	if err != nil {
		t.Fatal(err)
	}
	var status string
	for _, event := range events {
		if event.Type == "acp" && event.ACP != nil {
			status = event.ACP.Error
		}
	}
	if status != "" {
		t.Fatalf("the thread's status while the continuation works = %q, want no failure", status)
	}
	jaz.release()
}

// Live input, as voice sends, to a turn waiting to retry waits for the turn
// instead of failing, even after its caller has gone; when the turn ends it
// starts the next one.
func TestLiveInputToATurnWaitingToRetryWaitsForIt(t *testing.T) {
	jaz := startFailingJaz(t, time.Hour)
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: jaz.root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "plan the trip provider fails 1 overloaded", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	jaz.eventually("the turn waiting to retry", func() bool { return strings.Contains(jaz.status(thread.ID).Error, "Retrying in") })
	input := make(chan error, 1)
	call, hangUp := context.WithCancel(jaz.ctx)
	before := cpuTime(t)
	go func() {
		_, err := jaz.manager.Input(call, acp.SteerRequest{Session: thread.ID, Message: "also book the hotel"})
		input <- err
	}()
	select {
	case err := <-input:
		t.Fatalf("live input returned %v while the turn waited, want it to wait", err)
	case <-time.After(300 * time.Millisecond):
	}
	if busy := cpuTime(t) - before; busy > 150*time.Millisecond {
		t.Fatalf("waiting live input used %s of CPU in 300ms, want it to block", busy)
	}
	hangUp()

	if _, err := jaz.manager.Cancel(jaz.ctx, thread.ID); err != nil {
		t.Fatal(err)
	}
	if err := <-input; err != nil {
		t.Fatalf("live input after the turn ended = %v", err)
	}
	jaz.eventually("the input's turn", func() bool { return jaz.promptsContaining("also book the hotel") == 1 })
}
