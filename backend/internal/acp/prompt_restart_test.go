package acp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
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
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/prompt"
)

// A separate process stops at a durable boundary without letting the sender
// finish its next step, as a process killed during startup does.
type restartBoundaryStore struct {
	acp.Store
	stage string
	root  string
}

func (s restartBoundaryStore) StartSessionTurn(id string, turn storage.Turn, messages ...storage.Message) error {
	err := s.Store.StartSessionTurn(id, turn, messages...)
	if err == nil && s.stage == "turn" {
		if err := os.WriteFile(filepath.Join(s.root, "thread"), []byte(id), 0o600); err != nil {
			return err
		}
		os.Exit(42)
	}
	return err
}

func (s restartBoundaryStore) ClaimQueuedTurn(session storage.Session, prompt storage.QueuedMessage) error {
	err := s.Store.ClaimQueuedTurn(session, prompt)
	if err == nil && s.stage == "claim" {
		if err := os.WriteFile(filepath.Join(s.root, "thread"), []byte(session.ID), 0o600); err != nil {
			return err
		}
		os.Exit(42)
	}
	return err
}

func TestPromptRestartProcess(t *testing.T) {
	root := os.Getenv("JAZ_PROMPT_RESTART_ROOT")
	if root == "" {
		return
	}
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	agent := os.Getenv("JAZ_PROMPT_RESTART_AGENT")
	stage := os.Getenv("JAZ_PROMPT_RESTART_STAGE")
	boundary := restartBoundaryStore{Store: store, stage: stage, root: root}
	env := map[string]string{
		"JAZ_FAKE_ACP_REQUEST_LOG":  filepath.Join(root, "requests.jsonl"),
		"JAZ_FAKE_ACP_START_LOG":    filepath.Join(root, "pids"),
		"JAZ_FAKE_ACP_BLOCK_PROMPT": "1",
	}
	if stage == "start" || stage == "new" {
		hold := filepath.Join(root, "hold")
		if err := os.WriteFile(hold, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if stage == "start" {
			env["JAZ_FAKE_ACP_START_HOLD"] = hold
		} else {
			env["JAZ_FAKE_ACP_NEW_HOLD"] = hold
		}
	}
	if stage == "written" || stage == "legacy" || stage == "acted" || stage == "metadata" || stage == "confirming" || strings.HasPrefix(stage, "confirmed-") {
		hold := filepath.Join(root, "hold")
		if err := os.WriteFile(hold, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		env["JAZ_FAKE_ACP_THINK_HOLD"] = hold
		env["JAZ_FAKE_ACP_BOUNDARY_READY"] = filepath.Join(root, "ready")
		if stage == "acted" {
			env["JAZ_FAKE_ACP_EFFECT"] = filepath.Join(root, "effects")
		}
		if stage == "confirming" {
			env["JAZ_FAKE_ACP_FIRST_UPDATE"] = "tool"
		} else if stage == "metadata" {
			env["JAZ_FAKE_ACP_FIRST_UPDATE"] = "metadata"
		} else if strings.HasPrefix(stage, "confirmed-") {
			first := strings.TrimPrefix(stage, "confirmed-")
			switch first {
			case "end-turn", "cancelled", "error", "failure":
				env["JAZ_FAKE_ACP_PROMPT_RESPONSE"] = first
			default:
				env["JAZ_FAKE_ACP_FIRST_UPDATE"] = first
			}
		}
	}
	if stage == "steered" {
		env["JAZ_FAKE_ACP_PROMPT_QUEUEING"] = "1"
		env["JAZ_FAKE_ACP_UNREAD_PROMPT"] = "Unread question"
	}
	env["JAZ_FAKE_ACP_UNIQUE_SESSION"] = "cwd"
	manager := newFakeNamedAgentManagerWithOptions(t, boundary, root, agent, env, "", "", func(cfg *acp.Config) {
		if stage == "turn" || stage == "steered" {
			cfg.TurnContext = func(context.Context, string, string) (prompt.Sections, error) {
				return prompt.Sections{
					{Kind: prompt.Memory, Text: "original journal memory"},
					{Kind: prompt.Routine, Text: "original routine schedule"},
					{Kind: prompt.Board, Text: "original board feedback"},
				}, nil
			}
			cfg.SteerNote = func(storage.Session) string { return "original task delta" }
		}
	})
	kind := os.Getenv("JAZ_PROMPT_RESTART_KIND")
	id := os.Getenv("JAZ_PROMPT_RESTART_SESSION")
	if id != "" {
		if err := manager.ResumeInterruptedTurn(t.Context(), id); err != nil {
			t.Fatal(err)
		}
	} else if kind == "worker" {
		parentDir := filepath.Join(root, "parent")
		if err := os.MkdirAll(parentDir, 0o700); err != nil {
			t.Fatal(err)
		}
		parentManager := newFakeNamedAgentManagerWithOptions(t, store, root, agent, map[string]string{"JAZ_FAKE_ACP_UNIQUE_SESSION": "cwd"}, "", "")
		parent, err := parentManager.CreateSession(t.Context(), acp.SpawnRequest{ACPAgent: agent, Slug: "parent", SourceType: storage.SourceBot, Directory: parentDir})
		if err != nil {
			t.Fatal(err)
		}
		sendAndWait(t, t.Context(), parentManager, parent.ID, "hello")
		if err := store.FinishSessionTurn(parent.ID, storage.StatusIdle, "", time.Now(), nil); err != nil {
			t.Fatal(err)
		}
		parentManager.Close()
		job, err := manager.Start(t.Context(), acp.SpawnRequest{ACPAgent: agent, Slug: "worker", ParentID: parent.ID, SourceType: storage.SourceBotWorker, SourceID: parent.ID, Directory: root, Commitment: owe(t, store, parent.ID)}, storage.QueuedMessage{Text: "Original task to deliver", From: parent.ID})
		if err != nil {
			t.Fatal(err)
		}
		id = job.ID
	} else {
		source := ""
		if kind == "result" {
			source = storage.SourceBot
		}
		session, err := manager.CreateSession(t.Context(), acp.SpawnRequest{ACPAgent: agent, Slug: "restart", Directory: root, SourceType: source})
		if err != nil {
			t.Fatal(err)
		}
		id = session.ID
		prompt := storage.QueuedMessage{Text: "Original task to deliver", SentAt: time.Now(), Contexts: []storage.MessageContext{{Type: storage.ContextTypeSelection, Text: "quoted specification"}}}
		if kind == "result" {
			prompt = storage.QueuedMessage{Text: "Original result to deliver", Kind: storage.QueuedMessageKindInternal, Output: &storage.TurnOutput{ReplyTo: "asker", Hops: 2}}
		}
		if err := store.QueueTurn(storage.TurnDelivery{SessionID: session.ID, Message: prompt}); err != nil {
			t.Fatal(err)
		}
		session, err = store.LoadSession(session.ID)
		if err != nil {
			t.Fatal(err)
		}
		prompt = session.QueuedMessages[0]
		if err := boundary.ClaimQueuedTurn(session, prompt); err != nil {
			t.Fatal(err)
		}
		handler := &server.Server{Store: store, ACP: manager, Locks: sessionlock.New(), Events: sessionevents.New()}
		go func() {
			if err := handler.ResumeInterruptedTurn(t.Context(), id); err != nil {
				t.Error(err)
			}
		}()
	}
	if err := os.WriteFile(filepath.Join(root, "thread"), []byte(id), 0o600); err != nil {
		t.Fatal(err)
	}
	if stage == "start" || stage == "new" {
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			pids, _ := os.ReadFile(filepath.Join(root, "pids"))
			requests, _ := os.ReadFile(filepath.Join(root, "requests.jsonl"))
			if stage == "start" && len(pids) > 0 || stage == "new" && strings.Contains(string(requests), `"method":"session/new"`) {
				os.Exit(42)
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatal("agent never reached the held startup boundary")
	}
	if stage == "written" || stage == "legacy" || stage == "acted" || stage == "metadata" {
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			if _, err := os.Stat(filepath.Join(root, "ready")); err == nil {
				if stage == "legacy" {
					thread, err := store.LoadSession(id)
					if err != nil {
						t.Fatal(err)
					}
					thread.Turn.Prompt = nil
					if err := store.StartSessionTurn(id, *thread.Turn); err != nil {
						t.Fatal(err)
					}
				}
				os.Exit(42)
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatal("agent never reached prompt boundary")
	}
	ctx := testContext(t)
	waitForBlockingTool(t, ctx, manager, id)
	if stage == "steered" {
		// The agent takes the first message in; the second waits in its queue.
		for kept, text := range []string{"Read question", "Unread question"} {
			if _, err := manager.Input(ctx, acp.SteerRequest{Session: id, Message: text, FromUser: true}); err != nil {
				t.Fatal(err)
			}
			for {
				requests, _ := os.ReadFile(filepath.Join(root, "requests.jsonl"))
				thread, err := store.LoadSession(id)
				if err != nil {
					t.Fatal(err)
				}
				if strings.Contains(string(requests), text) && thread.Turn != nil && len(thread.Turn.Steers) == kept {
					break
				}
				select {
				case <-ctx.Done():
					t.Fatalf("steer %q did not settle: %+v", text, thread.Turn)
				case <-time.After(10 * time.Millisecond):
				}
			}
		}
	}
	manager.Close()
	os.Exit(42)
}

func TestRestartSendsOnTheSteersTheAgentHadNotTakenIn(t *testing.T) {
	root, id := crashedPrompt(t, acp.AgentClaude, "user", "steered")
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	thread, err := store.LoadSession(string(id))
	if err != nil || thread.Turn == nil || len(thread.Turn.Steers) != 1 {
		t.Fatalf("missing unread steer journal: %+v, %v", thread.Turn, err)
	}
	steer := thread.Turn.Steers[0]
	if steer.Input == nil || !strings.Contains(steer.Input.Context.Text(), "original task delta") {
		t.Fatalf("steer omitted its task context: %+v", steer)
	}
	thread.Turn.Steers = []storage.TurnPrompt{
		{Message: "Legacy steer before"},
		steer,
		{Message: "Legacy steer after"},
	}
	if err := store.StartSessionTurn(thread.ID, *thread.Turn); err != nil {
		t.Fatal(err)
	}
	if err := store.UpdateSessionStatus(thread.ID, storage.StatusInterrupted, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentClaude, map[string]string{
		"JAZ_FAKE_ACP_RESUME": "1", "JAZ_FAKE_ACP_PROMPT_QUEUEING": "1", "JAZ_FAKE_ACP_UNIQUE_SESSION": "cwd", "JAZ_FAKE_ACP_REQUEST_LOG": filepath.Join(root, "resumed.jsonl"),
	}, "", "")
	t.Cleanup(manager.Close)
	locks, events := sessionlock.New(), sessionevents.New()
	handler := &server.Server{Store: store, ACP: manager, Locks: locks, Events: events}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	if err := sessionrecovery.Resume(ctx, store, handler, locks, events, log.New(os.Stderr)); err != nil {
		t.Fatal(err)
	}
	if job, err := manager.Wait(ctx, acp.WaitRequest{Session: string(id)}); err != nil || job.State != acp.StateIdle {
		t.Fatalf("recovered job = %+v, %v", job, err)
	}
	requests := capturedPromptBlocks(t, filepath.Join(root, "resumed.jsonl"))
	if len(requests) != 4 || !bytes.Contains(requests[0][0], []byte("Continue from where you left off.")) ||
		!bytes.Contains(requests[1][0], []byte("Legacy steer before")) || !bytes.Contains(requests[3][0], []byte("Legacy steer after")) {
		t.Fatalf("recovery did not send each unread steer in order: %s", requests)
	}
	if !slices.EqualFunc(requests[2], steer.ProviderBlocks, equalRawJSON) {
		t.Fatalf("recovery changed a journaled steer block: %s vs %s", requests[2], steer.ProviderBlocks)
	}
	messages, err := store.LoadMessageRecords(string(id))
	if err != nil {
		t.Fatal(err)
	}
	var users []string
	for _, message := range messages {
		if message.Role == "user" {
			users = append(users, message.Content)
		}
	}
	if !slices.Equal(users, []string{"Original task to deliver", "Read question", "Unread question"}) {
		t.Fatalf("user messages = %q", users)
	}
}

func TestRestartReplaysContextOnlyJournal(t *testing.T) {
	const contextText = "Persisted restart context quotes $fixture-review"
	input := prompt.Freeze(prompt.Sections{{Kind: prompt.Memory, Text: contextText}}, "")
	legacy := input
	legacy.Text = contextText
	block := json.RawMessage(`{"type":"text","text":"Persisted restart context quotes $fixture-review"}`)
	context := &protocol.ACPTurnContext{Application: "Frozen native context"}
	for _, tc := range []struct {
		name          string
		pending       storage.TurnPrompt
		wantsSeparate string
	}{
		{"typed input without native context", storage.TurnPrompt{Input: &input}, ""},
		{"provider blocks", storage.TurnPrompt{ProviderBlocks: []json.RawMessage{block}}, ""},
		{"upgrade old combined input", storage.TurnPrompt{Input: &legacy, ProviderBlocks: []json.RawMessage{block}}, contextText},
		{"separate input", storage.TurnPrompt{Input: &input, ProviderContext: context}, "Frozen native context"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, root := newTestStore(t)
			requestLog := filepath.Join(root, "requests.jsonl")
			env := map[string]string{"JAZ_FAKE_ACP_REQUEST_LOG": requestLog, "JAZ_FAKE_ACP_TURN_CONTEXT": "0"}
			if tc.wantsSeparate != "" {
				env["JAZ_FAKE_ACP_TURN_CONTEXT"] = "1"
			}
			manager := newFakeCodexManager(t, store, root, env)
			t.Cleanup(manager.Close)
			ctx := testContext(t)
			session, err := manager.CreateSession(ctx, acp.SpawnRequest{ACPAgent: acp.AgentCodex, Slug: "context-only", Directory: root})
			if err != nil {
				t.Fatal(err)
			}
			if err := store.StartSessionTurn(session.ID, storage.Turn{Prompt: &tc.pending}); err != nil {
				t.Fatal(err)
			}
			if err := store.UpdateSessionStatus(session.ID, storage.StatusInterrupted, "", time.Time{}); err != nil {
				t.Fatal(err)
			}
			if err := manager.ResumeInterruptedTurn(ctx, session.ID); err != nil {
				t.Fatal(err)
			}
			if job, err := manager.Wait(ctx, acp.WaitRequest{Session: session.ID}); err != nil || job.State != acp.StateIdle {
				t.Fatalf("recovered job = %+v, %v", job, err)
			}
			for _, req := range readFakeACPRequests(t, requestLog) {
				if req.Method != "session/prompt" {
					continue
				}
				var params struct {
					Prompt []json.RawMessage
					Meta   map[string]map[string]string `json:"_meta"`
				}
				if err := json.Unmarshal(req.Params, &params); err != nil {
					t.Fatal(err)
				}
				if tc.pending.Input != nil {
					if len(params.Prompt) != 0 || params.Meta["jaz.dev/turnContext"]["application"] != tc.wantsSeparate {
						t.Fatalf("replayed context as user input: %s", req.Params)
					}
				} else if len(params.Prompt) != 1 || !bytes.Equal(params.Prompt[0], block) || len(params.Meta) != 0 {
					t.Fatalf("replayed unexpected provider input: %s", req.Params)
				}
				return
			}
			t.Fatal("the interrupted prompt was not replayed")
		})
	}
}

func TestRestartDeliversAnUnsentPromptAndContinuesADeliveredOne(t *testing.T) {
	for _, agent := range []string{acp.AgentCodex, acp.AgentClaude} {
		for _, kind := range []string{"worker", "user", "result"} {
			for _, stage := range []string{"claim", "start", "new", "turn", "delivered"} {
				t.Run(agent+"/"+kind+"/"+stage, func(t *testing.T) {
					root, id := crashedPrompt(t, agent, kind, stage)
					store, err := sqlitestore.New(root)
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = store.Close() })
					beforeRecovery, err := store.LoadSession(string(id))
					if err != nil {
						t.Fatal(err)
					}
					manager := newFakeNamedAgentManagerWithOptions(t, store, root, agent, map[string]string{
						"JAZ_FAKE_ACP_RESUME": "1", "JAZ_FAKE_ACP_UNIQUE_SESSION": "cwd", "JAZ_FAKE_ACP_REQUEST_LOG": filepath.Join(root, "resumed.jsonl"),
					}, "", "")
					t.Cleanup(manager.Close)
					locks, events := sessionlock.New(), sessionevents.New()
					handler := &server.Server{Store: store, ACP: manager, Locks: locks, Events: events}
					completed := make(chan storage.Session, 1)
					manager.TurnFinished = func(_ context.Context, job acp.Job) {
						thread, err := store.LoadSession(job.ID)
						if err != nil {
							t.Error(err)
						}
						completed <- thread
						if err := store.FinishSessionTurn(job.ID, storage.StatusIdle, "", time.Now(), nil); err != nil {
							t.Error(err)
						}
					}
					ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
					defer cancel()
					if err := sessionrecovery.Resume(ctx, store, handler, locks, events, log.New(os.Stderr)); err != nil {
						t.Fatal(err)
					}
					// A second recovery sweep must not send the same claimed input again.
					if err := sessionrecovery.Resume(ctx, store, handler, locks, events, log.New(os.Stderr)); err != nil {
						t.Fatal(err)
					}
					job, err := manager.Wait(ctx, acp.WaitRequest{Session: string(id)})
					if err != nil || job.State != acp.StateIdle {
						stored, _ := store.LoadSession(string(id))
						t.Fatalf("recovered job = %+v, %v; stored = %+v", job, err, stored)
					}
					thread := <-completed
					if thread.Turn == nil || thread.Turn.Prompt == nil || thread.Turn.Prompt.State != storage.PromptConfirmed {
						t.Fatalf("prompt was not confirmed: %+v", thread.Turn)
					}
					if stage != "delivered" && !thread.Turn.ContinuationOf.IsZero() {
						t.Fatalf("a new or unsent claim invented acknowledged ancestry: %+v", thread.Turn)
					}
					switch kind {
					case "worker":
						if thread.ParentID == "" || !thread.Turn.NotifyParent || !thread.Turn.ParentVisible {
							t.Fatalf("worker lost its result destination: %+v", thread)
						}
						commitments, err := store.ListOpenCommitments(t.Context(), thread.ParentID)
						if err != nil || len(commitments) != 1 || len(commitments[0].Threads) != 1 || commitments[0].Threads[0].ID != thread.ID {
							t.Fatalf("worker lost its commitment: %+v, %v", commitments, err)
						}
					case "user":
						if thread.Turn.Output == nil || !thread.Turn.Output.User {
							t.Fatalf("user turn lost its output: %+v", thread.Turn)
						}
					case "result":
						if !thread.Turn.AllowSilence || thread.Turn.Output == nil || thread.Turn.Output.ReplyTo != "asker" || thread.Turn.Output.Hops != 2 {
							t.Fatalf("result turn lost its routing: %+v", thread.Turn)
						}
					}
					requests, err := os.ReadFile(filepath.Join(root, "resumed.jsonl"))
					if err != nil {
						t.Fatal(err)
					}
					want := "Original task to deliver"
					if kind == "result" {
						want = "Original result to deliver"
					}
					if stage == "delivered" {
						want = "Continue from where you left off."
					}
					messages, err := store.LoadMessageRecords(string(id))
					if err != nil {
						t.Fatal(err)
					}
					users := 0
					for _, message := range messages {
						if message.Role == "user" {
							users++
							if message.Content != "Original task to deliver" || message.FromUser != (kind == "user") {
								t.Fatalf("altered user message: %+v", message)
							}
						}
					}
					wantUsers := 1
					if kind == "result" {
						wantUsers = 0
					}
					if users != wantUsers {
						t.Fatalf("user messages = %d, want %d", users, wantUsers)
					}
					if strings.Count(string(requests), `"method":"session/prompt"`) != 1 || strings.Count(string(requests), want) != 1 {
						t.Fatalf("restart lost or duplicated %q: %s", want, requests)
					}
					if stage == "turn" {
						frozen := beforeRecovery.Turn.Prompt
						if frozen == nil || frozen.Input == nil || !strings.Contains(frozen.Input.Context.Text(), "original board feedback") {
							t.Fatalf("missing frozen input: %+v", frozen)
						}
						wire := capturedPromptBlocks(t, filepath.Join(root, "resumed.jsonl"))
						if len(wire) != 1 || !slices.EqualFunc(wire[0], frozen.ProviderBlocks, equalRawJSON) {
							t.Fatalf("restart changed frozen blocks: %s vs %s", wire, frozen.ProviderBlocks)
						}
					}
					before, _ := os.ReadFile(filepath.Join(root, "requests.jsonl"))
					all := string(before) + string(requests)
					if strings.Count(all, "Original task to deliver")+strings.Count(all, "Original result to deliver") != 1 {
						t.Fatalf("original prompt was lost or repeated across the restart: %s", all)
					}
					if kind == "user" && strings.Count(all, "quoted specification") != 1 {
						t.Fatalf("user context was lost or repeated: %s", all)
					}
				})
			}
		}
	}
}

func crashedPrompt(t *testing.T, agent, kind, stage string) (string, []byte) {
	t.Helper()
	root := t.TempDir()
	return root, crashStoredPrompt(t, root, agent, kind, stage, "")
}

func crashStoredPrompt(t *testing.T, root, agent, kind, stage, session string) []byte {
	t.Helper()
	if err := os.Remove(filepath.Join(root, "ready")); err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), executable, "-test.run=^TestPromptRestartProcess$")
	cmd.Env = append(os.Environ(), "TMPDIR="+root, "JAZ_PROMPT_RESTART_ROOT="+root, "JAZ_PROMPT_RESTART_AGENT="+agent, "JAZ_PROMPT_RESTART_KIND="+kind, "JAZ_PROMPT_RESTART_STAGE="+stage, "JAZ_PROMPT_RESTART_SESSION="+session)
	output, err := cmd.CombinedOutput()
	// A crashed host can leave a fake waiting in startup. Reap only
	// the PIDs this helper recorded, before removing its files.
	pids, _ := os.ReadFile(filepath.Join(root, "pids"))
	for _, value := range strings.Fields(string(pids)) {
		pid, err := strconv.Atoi(value)
		if err != nil || pid <= 0 {
			t.Fatalf("invalid helper pid %q", value)
		}
		process, _ := os.FindProcess(pid)
		_ = process.Kill()
	}
	_ = os.Remove(filepath.Join(root, "pids"))
	var exited *exec.ExitError
	if !errors.As(err, &exited) || exited.ExitCode() != 42 {
		t.Fatalf("boundary process = %v: %s", err, output)
	}
	id, err := os.ReadFile(filepath.Join(root, "thread"))
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func (s restartBoundaryStore) SetTurnPromptState(id, agentSessionID string, startedAt time.Time, state storage.PromptState) error {
	stop := func() error {
		if err := os.WriteFile(filepath.Join(s.root, "thread"), []byte(id), 0o600); err != nil {
			return err
		}
		os.Exit(42)
		return nil
	}
	if s.stage == "confirming" && state == storage.PromptConfirmed {
		return stop()
	}
	err := s.Store.SetTurnPromptState(id, agentSessionID, startedAt, state)
	if err == nil && (s.stage == "sending" && state == storage.PromptSending || strings.HasPrefix(s.stage, "confirmed-") && state == storage.PromptConfirmed) {
		return stop()
	}
	return err
}

func equalRawJSON(a, b json.RawMessage) bool {
	return bytes.Equal(a, b)
}

func capturedPromptBlocks(t *testing.T, log string) [][]json.RawMessage {
	t.Helper()
	var results [][]json.RawMessage
	for _, request := range readFakeACPRequests(t, log) {
		if request.Method != "session/prompt" {
			continue
		}
		var params struct{ Prompt []json.RawMessage }
		if err := json.Unmarshal(request.Params, &params); err != nil {
			t.Fatal(err)
		}
		results = append(results, params.Prompt)
	}
	return results
}
