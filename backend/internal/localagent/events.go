package localagent

import (
	"context"

	"github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz-harness/schema"
	"github.com/gluonfield/jaz/protocol"
)

// Project directly at the store boundary. Engine subscribers can drop deltas.
func (s *session) AppendEvent(ctx context.Context, event schema.SessionEvent) (schema.SessionEvent, error) {
	if event.ThreadID != s.id {
		return event, nil
	}
	p := event.Payload
	update := map[string]any{}
	switch event.Type {
	case schema.EventAssistantDelta, schema.EventThinkingDelta:
		text, _ := p["delta"].(string)
		if text == "" {
			return event, nil
		}
		update["sessionUpdate"] = acp.SessionUpdateAgentMessageChunk
		if event.Type == schema.EventThinkingDelta {
			update["sessionUpdate"] = acp.SessionUpdateAgentThoughtChunk
		}
		update["content"] = acp.TextContentBlock{Kind: acp.ContentBlockText, TextContent: acp.TextContent{Text: text}}
		if id, ok := p["text_run_id"].(string); ok {
			update["messageId"] = id
			update["_meta"] = map[string]any{protocol.ACPAssistantMeta: map[string]any{"phase": p["assistant_phase"], "replace": p["projection_op"] == "replace"}}
		}
	case schema.EventUsageUpdated:
		// ACP consumes cumulative snapshots. The harness emits one delta per request.
		for key, value := range p {
			if n, ok := value.(int64); ok {
				s.usage[key] += n
			}
		}
		input, _ := p["input_tokens"].(int64)
		output, _ := p["output_tokens"].(int64)
		update["sessionUpdate"] = "usage_update"
		update["used"] = input + output
		update["size"] = s.window
		update["_meta"] = map[string]any{"usage": s.usage}
	case schema.EventToolCallStarted, schema.EventToolCallResult, schema.EventHostedToolActivity:
		update["toolCallId"] = p["call_id"]
		if p["status"] == "running" {
			update["sessionUpdate"] = acp.SessionUpdateToolCall
			update["status"] = acp.ToolCallStatusInProgress
			name, _ := p["tool"].(string)
			update["title"], update["rawInput"] = toolInput(name, p["arguments"])
		} else {
			update["sessionUpdate"] = acp.SessionUpdateToolCallUpdate
			update["status"] = p["status"]
			update["rawOutput"] = p["output"]
			if event.Type == schema.EventHostedToolActivity {
				update["title"] = p["tool"]
				update["rawOutput"] = p["detail"]
			}
		}
	default:
		return event, nil
	}
	return event, s.notify(ctx, update)
}
