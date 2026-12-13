package acp

import (
	"context"
	"encoding/json"
	"testing"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	"github.com/gluonfield/jaz/protocol"
)

func TestACPTransportDecodesChunkMessageID(t *testing.T) {
	update, err := acpschema.DecodeSessionUpdate(json.RawMessage(`{
		"sessionUpdate": "agent_message_chunk",
		"messageId": "provider-message-1",
		"content": {"type": "text", "text": "hello"}
	}`))
	if err != nil {
		t.Fatal(err)
	}
	message, ok := update.(acpschema.AgentMessageChunkUpdate)
	if !ok {
		t.Fatalf("decoded %T, want AgentMessageChunkUpdate", update)
	}
	if got := derefString(message.MessageID); got != "provider-message-1" {
		t.Fatalf("messageId = %q, want provider-message-1", got)
	}
}

func TestAgentMessageChunkMessageIDPersistsTextRunID(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "message-id", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	manager := NewManager(store, Config{}, nil)
	manager.Events = sessionevents.New()
	job := &jobState{Job: Job{ID: session.ID, Slug: session.Slug, ACPAgent: AgentCodex, ACPSession: "acp-session"}}
	manager.jobsByID[session.ID] = job
	manager.jobsByACP["acp-session"] = job

	_, rpcErr := manager.handleJSONRPC(context.Background(), jsonrpc.Request{
		Method: acpschema.ClientMethodSessionUpdate,
		Params: mustJSON(t, map[string]any{
			"sessionId": "acp-session",
			"update": map[string]any{
				"sessionUpdate": "agent_message_chunk",
				"messageId":     "provider-message-1",
				"content":       map[string]any{"type": "text", "text": "hello"},
			},
		}),
	})
	if rpcErr != nil {
		t.Fatal(rpcErr)
	}
	manager.withACPTranscriptBarrier(job.eventView(), nil)

	stored, err := store.LoadSessionEvents(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored) != 1 || stored[0].Type != sessionevents.TypeACPMessage {
		t.Fatalf("stored events = %#v", stored)
	}
	if stored[0].Content != "hello" || stored[0].ACP.TextRunID != "message:provider-message-1" {
		t.Fatalf("stored message event = %#v", stored[0])
	}
}

func TestAssistantItemCorrectionsSurviveFlushAndTurnBoundary(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "updates", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	manager := NewManager(store, Config{}, nil)
	manager.Events = sessionevents.New()
	job := &jobState{Job: Job{ID: session.ID, ACPAgent: AgentCodex, ACPSession: "session"}}
	manager.jobsByID[session.ID] = job
	update := func(id, text, phase string, replace bool) {
		manager.applyJobUpdate(job, mustJSON(t, map[string]any{
			"sessionUpdate": "agent_message_chunk", "messageId": id,
			"_meta":   map[string]any{"jaz.dev/assistant": map[string]any{"phase": phase, "replace": replace}},
			"content": map[string]any{"type": "text", "text": text},
		}))
		manager.withACPTranscriptBarrier(job.eventView(), nil)
	}
	job.startTurn(CompletionInline, false, false)
	update("note", "Draft", "", false)
	update("note", "Looking.", "commentary", true)
	update("result", "Two.", "unknown", false)
	update("final", "Done.", "final_answer", false)
	update("result", "Three.", "partial_answer", true)
	if job.Assistant != "Looking.Three.Done." || job.Result != "Three.Done." || job.Reply != "Done." {
		t.Fatalf("live result = %q / %q / %q", job.Assistant, job.Result, job.Reply)
	}
	restored, err := manager.restoreTurnResult(t.Context(), Job{ID: session.ID})
	if err != nil || restored.Result != job.Result {
		t.Fatalf("restored answer = %q (%v)", restored.Result, err)
	}
	job.startTurn(CompletionInline, false, false)
	update("result", "Next.", "unknown", false)
	stored, err := store.LoadSessionEvents(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	items := protocol.CompactTranscript(stored)
	if len(items) != 4 || items[0].Content != "Looking." || items[0].ACP.AssistantPhase != protocol.PhaseCommentary ||
		items[1].Content != "Three." || items[1].ACP.AssistantPhase != protocol.PhasePartialAnswer ||
		items[2].Content != "Done." || items[3].Content != "Next." || items[3].ACP.AssistantPhase != "" {
		t.Fatalf("reloaded messages = %+v", items)
	}
}

func TestCodexHiddenWarningsDoNotPolluteAssistantAnswer(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "warning", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	manager := NewManager(store, Config{}, nil)
	manager.Events = sessionevents.New()
	job := &jobState{Job: Job{ID: session.ID, ACPAgent: AgentCodex, ACPSession: "acp-session"}}
	manager.jobsByID[session.ID] = job
	manager.jobsByACP["acp-session"] = job

	for _, message := range []struct{ id, text string }{
		{"", "Warning: Falling back from WebSockets to HTTPS transport. disconnected\n\n"},
		{"codex:warning:turn:1", "Falling back from WebSockets to HTTPS transport. disconnected"},
		{"https-answer", "done"},
	} {
		update := map[string]any{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]any{"type": "text", "text": message.text},
		}
		if message.id != "" {
			update["messageId"] = message.id
		}
		_, rpcErr := manager.handleJSONRPC(context.Background(), jsonrpc.Request{
			Method: acpschema.ClientMethodSessionUpdate,
			Params: mustJSON(t, map[string]any{"sessionId": "acp-session", "update": update}),
		})
		if rpcErr != nil {
			t.Fatal(rpcErr)
		}
	}
	manager.withACPTranscriptBarrier(job.eventView(), nil)

	stored, err := store.LoadSessionEvents(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored) != 1 || stored[0].Type != sessionevents.TypeACPMessage || stored[0].Content != "done" || job.Assistant != "done" {
		t.Fatalf("stored = %#v, assistant = %q", stored, job.Assistant)
	}
}

// Codex sends warnings as plain message chunks without a message id, so
// recognition rests on the text and the agent alone.
func TestCodexHiddenWarningsNeedNoMessageIDAndStayCodexOnly(t *testing.T) {
	update, err := acpschema.DecodeSessionUpdate(json.RawMessage(`{
		"sessionUpdate": "agent_message_chunk",
		"content": {"type": "text", "text": "Warning: Falling back from WebSockets to HTTPS transport. disconnected\n\n"}
	}`))
	if err != nil {
		t.Fatal(err)
	}
	if !codexHiddenWarning(AgentCodex, update) {
		t.Fatal("codex transport fallback was not recognized")
	}
	if codexHiddenWarning(AgentClaude, update) {
		t.Fatal("non-codex output was suppressed")
	}
	answer, err := acpschema.DecodeSessionUpdate(json.RawMessage(`{
		"sessionUpdate": "agent_message_chunk",
		"content": {"type": "text", "text": "answer"}
	}`))
	if err != nil {
		t.Fatal(err)
	}
	if codexHiddenWarning(AgentCodex, answer) {
		t.Fatal("ordinary codex output was suppressed")
	}
}

// The fallback-metadata warning is the only signal that a session is running on
// guessed model metadata, so it must reach the transcript.
func TestCodexModelMetadataWarningStaysVisible(t *testing.T) {
	update, err := acpschema.DecodeSessionUpdate(json.RawMessage(`{
		"sessionUpdate": "agent_message_chunk",
		"content": {"type": "text", "text": "Warning: Model metadata for ` + "`gpt-5.6-sol`" + ` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.\n\n"}
	}`))
	if err != nil {
		t.Fatal(err)
	}
	if codexHiddenWarning(AgentCodex, update) {
		t.Fatal("fallback metadata warning was suppressed")
	}
}

func TestJobTextBuffersPreserveProviderChunks(t *testing.T) {
	job := &jobState{}
	job.applyAssistantLocked(assistantChunk{text: "Done."}, true)
	job.applyAssistantLocked(assistantChunk{text: "Next"}, true)
	job.appendThoughtLocked("Line one")
	job.appendThoughtLocked("\n\nLine two")
	if job.Assistant != "Done.Next" {
		t.Fatalf("assistant text = %q", job.Assistant)
	}
	if job.Thought != "Line one\n\nLine two" {
		t.Fatalf("thought text = %q", job.Thought)
	}
}

func TestAssistantCorrectionCannotAbsorbAnonymousOutput(t *testing.T) {
	job := &jobState{}
	job.applyAssistantLocked(assistantChunk{id: "unlabelled", text: "Two."}, true)
	job.applyAssistantLocked(assistantChunk{text: "Report ready."}, true)
	job.applyAssistantLocked(assistantChunk{id: "unlabelled", text: "Three.", replace: true}, true)
	if job.Result != "Three.Report ready." || job.Reply != "Report ready." {
		t.Fatalf("correction changed an unrelated message: result=%q reply=%q", job.Result, job.Reply)
	}
}

func TestOnlySuccessfulTurnsSettleAnAssistantReply(t *testing.T) {
	for _, check := range []struct{ state, reason, want string }{
		{StateCancelled, StopReasonCancelled, ""},
		{StateFailed, "error", ""},
		{StateIdle, StopReasonParked, ""},
		{StateIdle, StopReasonEndTurn, "Done."},
	} {
		job := Job{State: check.state, StopReason: check.reason, Reply: "Done."}
		if got := FinishedEvent(job, nil).Assistant; got != check.want {
			t.Fatalf("%s %s settled %q", check.state, check.reason, got)
		}
	}
}
