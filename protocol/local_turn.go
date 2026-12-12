package protocol

import "encoding/json"

type LocalTurnEvent struct {
	Type           string          `json:"type"`
	Payload        json.RawMessage `json:"payload"`
	IdempotencyKey string          `json:"idempotency_key,omitempty"`
}

type AppendLocalTurnEventsRequest struct {
	TurnEpoch int64            `json:"turn_epoch"`
	Events    []LocalTurnEvent `json:"events"`
}

type CompleteLocalTurnRequest struct {
	TurnEpoch      int64  `json:"turn_epoch"`
	Status         string `json:"status"`
	AssistantText  string `json:"assistant_text,omitempty"`
	ErrorMessage   string `json:"error_message,omitempty"`
	NativeThreadID string `json:"native_thread_id,omitempty"`
	InputTokens    int64  `json:"input_tokens,omitempty"`
	CachedTokens   int64  `json:"cached_tokens,omitempty"`
	OutputTokens   int64  `json:"output_tokens,omitempty"`
}

func IsLocalTurnFrame(kind string) bool {
	switch kind {
	case TypeACPMessage, TypeACPThought, TypeArtifact, TypeGoalUpdate,
		TypeGoalClear, TypeAgentTask, TypeAgentSession, TypeProviderSubagent,
		TypeMCPApp, TypeLoopCreated, TypeSideChatMessage,
		"acp", "acp_tool", "acp_image", "acp_citations", "permission_request", "permission_response", "plan_update", "proposed_plan":
		return true
	}
	return false
}
