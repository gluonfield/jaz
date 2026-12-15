package acp_test

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/gluonfield/acp-transport/jsonrpc"
)

func fakePromptQueueing(response, capabilities map[string]any) bool {
	switch os.Getenv("JAZ_FAKE_ACP_PROMPT_QUEUEING") {
	case "1":
		capabilities["_meta"] = map[string]any{"claudeCode": map[string]bool{"promptQueueing": true}}
	case "antigravity":
		response["agentInfo"] = map[string]string{"name": "Antigravity ACP Server", "version": "1.5.14"}
		capabilities["_meta"] = map[string]any{"antigravity": map[string]any{"tier": true, "systemPrompt": map[string]bool{"append": true}}}
		capabilities["promptCapabilities"] = map[string]bool{"image": true, "embeddedContext": true}
	default:
		return false
	}
	return true
}

func fakePromptBoundary(t *testing.T, conn jsonrpc.MessageConn, prompt *jsonrpc.Message) bool {
	if path := os.Getenv("JAZ_FAKE_ACP_EFFECT"); path != "" {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.WriteString("effect\n"); err != nil {
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
	}
	kind := os.Getenv("JAZ_FAKE_ACP_FIRST_UPDATE")
	var update map[string]any
	switch kind {
	case "chunk", "thought":
		name := "agent_message_chunk"
		if kind == "thought" {
			name = "agent_thought_chunk"
		}
		update = map[string]any{"sessionUpdate": name, "content": map[string]any{"type": "text", "text": "starting"}}
	case "tool":
		update = map[string]any{"sessionUpdate": "tool_call", "toolCallId": "first-tool", "title": "work", "status": "in_progress"}
	case "plan":
		update = map[string]any{"sessionUpdate": "plan", "entries": []map[string]any{{"content": "work", "status": "in_progress", "priority": "high"}}}
	case "metadata":
		update = map[string]any{"sessionUpdate": "available_commands_update", "availableCommands": []map[string]any{{"name": "review"}}}
	}
	if update != nil {
		notify(conn, "session/update", map[string]any{"sessionId": fakeSessionID, "update": update})
	}
	if usage := os.Getenv("JAZ_FAKE_ACP_USAGE"); usage != "" {
		notify(conn, "session/update", map[string]any{
			"sessionId": fakeSessionID,
			"update":    map[string]any{"sessionUpdate": "usage_update", "used": 120, "size": 1000, "_meta": map[string]any{"usage": json.RawMessage(usage)}},
		})
	}
	if response := os.Getenv("JAZ_FAKE_ACP_PROMPT_RESPONSE"); response != "" {
		switch response {
		case "error":
			reply, _ := jsonrpc.NewErrorResponse(*prompt.ID, jsonrpc.InternalError("agent rejected task", nil))
			_ = conn.Send(context.Background(), reply)
		case "failure":
			sendResult(conn, prompt, map[string]any{"stopReason": "end_turn", "_meta": fakeFailureMeta(map[string]any{"category": "capacity", "title": "Selected model is at capacity", "actions": []string{"retry"}})})
		default:
			stop := response
			if stop == "end-turn" {
				stop = "end_turn"
			}
			sendResult(conn, prompt, map[string]any{"stopReason": stop})
		}
		return true
	}
	if path := os.Getenv("JAZ_FAKE_ACP_BOUNDARY_READY"); path != "" {
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return false
}
