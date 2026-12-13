package acp_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudlocal"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func TestManagerInputStartsAndNativelySteersWithoutQueueing(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	requestLog := filepath.Join(t.TempDir(), "requests.jsonl")
	const instructions = "For code changes, explicitly request `$fixture-review` in a later turn."
	const voiceContext = "User: Check disk space"
	manager := newFakeNamedAgentManagerWithOptions(t, store, t.TempDir(), "fake", map[string]string{
		"JAZ_FAKE_ACP_NATIVE_STEERING": "1",
		"JAZ_FAKE_ACP_REQUEST_LOG":     requestLog,
		"JAZ_FAKE_ACP_TURN_CONTEXT":    "1",
	}, "", "", func(cfg *acp.Config) {
		cfg.TurnContext = func(context.Context, string, string) (prompt.Sections, error) {
			return prompt.Sections{{Kind: prompt.Instructions, Text: instructions}}, nil
		}
	})
	t.Cleanup(manager.Close)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: "fake", Slug: "fake-native-steer"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = manager.Cancel(context.Background(), spawned.SessionID) }()

	if _, err := manager.Input(ctx, acp.SteerRequest{Session: spawned.SessionID, Message: "block until cancelled"}); err != nil {
		t.Fatal(err)
	}
	contexts := []storage.MessageContext{{Type: storage.ContextTypeVoice, ID: "call", RequestID: "follow-up", Text: voiceContext}}
	if _, err := manager.Input(ctx, acp.SteerRequest{
		Session: spawned.SessionID, Message: "native follow-up",
		Contexts: contexts, InputEvent: cloudlocal.InputEvent(cloudsync.StartLocalTurnRequest{
			SubmitTurn: protocol.SubmitTurn{ThreadPrompt: protocol.ThreadPrompt{Text: "native follow-up", Contexts: contexts}},
		}),
	}); err != nil {
		t.Fatal(err)
	}
	job, err := manager.Wait(ctx, acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if job.State != acp.StateIdle || job.StopReason == acp.StopReasonCancelled || job.Assistant != "hello from native steer" {
		t.Fatalf("native steer state=%s stop=%q assistant=%q error=%q", job.State, job.StopReason, job.Assistant, job.Error)
	}
	requests, err := os.ReadFile(requestLog)
	if err != nil {
		t.Fatal(err)
	}
	requestText := string(requests)
	if strings.Count(requestText, `"method":"session/prompt"`) != 1 ||
		strings.Count(requestText, `"method":"_session/steering"`) != 1 ||
		!strings.Contains(requestText, `"waitForCompletion":true`) ||
		strings.Contains(requestText, `"method":"session/cancel"`) {
		t.Fatalf("native steer requests = %s", requestText)
	}
	for _, req := range readFakeACPRequests(t, requestLog) {
		switch req.Method {
		case "session/prompt", "_session/steering":
		default:
			continue
		}
		var params struct {
			Prompt []struct{ Text string }
			Meta   map[string]map[string]string `json:"_meta"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			t.Fatal(err)
		}
		extra := params.Meta["jaz.dev/turnContext"]
		if req.Method == "session/prompt" && (len(params.Prompt) != 1 || params.Prompt[0].Text != "block until cancelled" || extra["application"] != instructions) {
			t.Fatalf("%s mixed user input and turn context: %s", req.Method, req.Params)
		}
		if req.Method == "_session/steering" && (len(params.Prompt) != 2 || params.Prompt[0].Text != "native follow-up" || !strings.Contains(params.Prompt[1].Text, voiceContext) || len(extra) != 0) {
			t.Fatalf("steering did not deliver the voice excerpt as user input: %s", req.Params)
		}
	}
	messages, err := store.LoadMessages(spawned.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 2 ||
		provider.MessageContent(messages[0]) != "block until cancelled" ||
		provider.MessageContent(messages[1]) != "native follow-up" {
		t.Fatalf("messages = %#v", messages)
	}
	events, err := store.LoadSessionEvents(spawned.SessionID)
	if err != nil || !slices.ContainsFunc(events, func(event sessionevents.Event) bool {
		return event.Type == cloudlocal.InputEventType && strings.Contains(event.Content, voiceContext)
	}) {
		t.Fatalf("the native follow-up was not journaled for the Cloud transcript: %v", err)
	}
}

func TestManagerSteerInternalReachesTheTurnWithoutAUserMessage(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	requestLog := filepath.Join(t.TempDir(), "requests.jsonl")
	manager := newFakeAgentManager(t, store, t.TempDir(), map[string]string{
		"JAZ_FAKE_ACP_NATIVE_STEERING": "1",
		"JAZ_FAKE_ACP_REQUEST_LOG":     requestLog,
	})
	t.Cleanup(manager.Close)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: "fake", Slug: "fake-internal-steer"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = manager.Cancel(context.Background(), spawned.SessionID) }()

	if _, err := manager.StartInternalTurn(ctx, acp.InternalTurnRequest{Session: spawned.SessionID, Message: "block until cancelled"}); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.SteerInternal(ctx, spawned.SessionID, "Research: second finding", false); err != nil {
		t.Fatal(err)
	}
	job, err := manager.Wait(ctx, acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if job.State != acp.StateIdle || job.Assistant != "hello from native steer" {
		t.Fatalf("internal steer state=%s stop=%q assistant=%q error=%q", job.State, job.StopReason, job.Assistant, job.Error)
	}
	requests, err := os.ReadFile(requestLog)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(requests), `"method":"_session/steering"`) || !strings.Contains(string(requests), "Research: second finding") {
		t.Fatalf("internal steer requests = %s", requests)
	}
	messages, err := store.LoadMessages(spawned.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 0 {
		t.Fatalf("hidden turn and steer left messages %#v", messages)
	}
}

func TestManagerSteerInternalLeavesAPendingQuestionToTheUser(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := newFakeAgentManager(t, store, t.TempDir(), map[string]string{
		"JAZ_FAKE_ACP_PROMPT_QUEUEING":   "1",
		"JAZ_FAKE_ACP_STRICT_ELICIT_HOL": "1",
	})
	manager.Events = sessionevents.New()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: "fake", Slug: "fake-internal-question"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = manager.Cancel(context.Background(), spawned.SessionID) }()

	sub := manager.Events.Subscribe(ctx, spawned.SessionID)
	if _, err := manager.StartInternalTurn(ctx, acp.InternalTurnRequest{Session: spawned.SessionID, Message: "ask then block"}); err != nil {
		t.Fatal(err)
	}
	waitForSteerEventType(t, sub, "permission_request")

	if _, err := manager.SteerInternal(ctx, spawned.SessionID, "Research: second finding", false); err == nil {
		t.Fatal("a hidden message was handed to a turn waiting on the user")
	}
	job, err := manager.Status(spawned.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if len(job.Permissions) != 1 || job.State != acp.StateRunning {
		t.Fatalf("question after a hidden message: state=%s permissions=%+v", job.State, job.Permissions)
	}
}

func TestUserSteerCancelsPendingQuestion(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := newFakeAgentManager(t, store, t.TempDir(), map[string]string{
		"JAZ_FAKE_ACP_PROMPT_QUEUEING":   "1",
		"JAZ_FAKE_ACP_STRICT_ELICIT_HOL": "1",
	})
	manager.Events = sessionevents.New()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: "fake", Slug: "fake-question"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = manager.Cancel(context.Background(), spawned.SessionID) }()

	sub := manager.Events.Subscribe(ctx, spawned.SessionID)
	if _, err := manager.Send(ctx, acp.SendRequest{Session: spawned.SessionID, Message: "ask then block", Completion: acp.CompletionInline}); err != nil {
		t.Fatal(err)
	}
	waitForSteerEventType(t, sub, "permission_request")

	if _, err := manager.Steer(ctx, acp.SteerRequest{Session: spawned.SessionID, Message: "say hello", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	job, err := manager.Wait(ctx, acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if job.State != acp.StateIdle || job.Assistant != "hello from fake agent" {
		t.Fatalf("steered job state=%s stop=%q assistant=%q error=%q", job.State, job.StopReason, job.Assistant, job.Error)
	}
	if manager.AwaitsAnswer(spawned.SessionID) {
		t.Fatal("ordinary user input kept the superseded question")
	}
	messages, err := store.LoadMessages(spawned.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 2 ||
		provider.MessageContent(messages[0]) != "ask then block" ||
		provider.MessageContent(messages[1]) != "say hello" {
		t.Fatalf("messages = %#v", messages)
	}
}

func TestManagerSteerHandsOffWhenQuestionCancelStopsPrompt(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := newFakeAgentManager(t, store, t.TempDir(), map[string]string{
		"JAZ_FAKE_ACP_PROMPT_QUEUEING":    "1",
		"JAZ_FAKE_ACP_ELICIT_CANCEL_STOP": "1",
		"JAZ_FAKE_ACP_STRICT_ELICIT_HOL":  "1",
	})
	manager.Events = sessionevents.New()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: "fake", Slug: "fake-question-cancel"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = manager.Cancel(context.Background(), spawned.SessionID) }()

	sub := manager.Events.Subscribe(ctx, spawned.SessionID)
	if _, err := manager.Send(ctx, acp.SendRequest{Session: spawned.SessionID, Message: "ask then block", Completion: acp.CompletionInline}); err != nil {
		t.Fatal(err)
	}
	waitForSteerEventType(t, sub, "permission_request")

	if _, err := manager.Steer(ctx, acp.SteerRequest{Session: spawned.SessionID, Message: "say hello"}); err != nil {
		t.Fatal(err)
	}
	job, err := manager.Wait(ctx, acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if job.State != acp.StateIdle || job.Assistant != "hello from fake agent" {
		t.Fatalf("steered job state=%s stop=%q assistant=%q error=%q", job.State, job.StopReason, job.Assistant, job.Error)
	}
}

func TestManagerSteerReusesPendingQuestionHandoff(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	requestLog := filepath.Join(t.TempDir(), "requests.jsonl")
	manager := newFakeAgentManager(t, store, t.TempDir(), map[string]string{
		"JAZ_FAKE_ACP_PROMPT_QUEUEING":   "1",
		"JAZ_FAKE_ACP_STRICT_ELICIT_HOL": "1",
		"JAZ_FAKE_ACP_ELICIT_STOP_DELAY": "1",
		"JAZ_FAKE_ACP_REQUEST_LOG":       requestLog,
	})
	manager.Events = sessionevents.New()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	spawned, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: "fake", Slug: "fake-question-two-steers"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = manager.Cancel(context.Background(), spawned.SessionID) }()

	sub := manager.Events.Subscribe(ctx, spawned.SessionID)
	if _, err := manager.Send(ctx, acp.SendRequest{Session: spawned.SessionID, Message: "ask then block", Completion: acp.CompletionInline}); err != nil {
		t.Fatal(err)
	}
	waitForSteerEventType(t, sub, "permission_request")

	// Each waits for the question's hand-off; they reach the agent in order.
	var steers []string
	for i := range 8 {
		steers = append(steers, fmt.Sprintf("steer %d", i+1))
	}
	for _, steer := range steers {
		if _, err := manager.Steer(ctx, acp.SteerRequest{Session: spawned.SessionID, Message: steer}); err != nil {
			t.Fatal(err)
		}
	}
	job, err := manager.Wait(ctx, acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if job.State != acp.StateIdle || job.Error != "" {
		t.Fatalf("steered job state=%s stop=%q assistant=%q error=%q", job.State, job.StopReason, job.Assistant, job.Error)
	}
	messages, err := store.LoadMessages(spawned.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	contents := []string{}
	for _, message := range messages {
		contents = append(contents, provider.MessageContent(message))
	}
	if !slices.Equal(contents, append([]string{"ask then block"}, steers...)) {
		t.Fatalf("messages = %q", contents)
	}
	requests, err := os.ReadFile(requestLog)
	if err != nil {
		t.Fatal(err)
	}
	sent := 0
	for _, steer := range steers {
		at := strings.Index(string(requests), strconv.Quote(steer))
		if at < sent {
			t.Fatalf("steers reached the agent out of order: %s", requests)
		}
		sent = at
	}
	events, err := store.LoadSessionEvents(spawned.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if countACPMessage(events, "hello from fake agent") < 2 {
		t.Fatalf("steered prompts did not both complete: %#v", events)
	}
}

func waitForSteerEventType(t *testing.T, ch <-chan sessionevents.Event, eventType string) {
	t.Helper()
	for {
		select {
		case event := <-ch:
			if event.Type == eventType {
				return
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("timed out waiting for %q event", eventType)
		}
	}
}
