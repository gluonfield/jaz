package protocol

import (
	"encoding/json"
	"time"
)

type LocalTurnRequest struct {
	SubmitTurn
	RunnerID        string `json:"runner_id"`
	Agent           string `json:"agent,omitempty"`
	Model           string `json:"model,omitempty"`
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
	ClaimNext       bool   `json:"claim_next,omitempty"`
	Interrupt       bool   `json:"interrupt,omitempty"`
}

type LocalTurnLease struct {
	Turn        Turn               `json:"turn"`
	Replayed    bool               `json:"replayed"`
	Waiting     bool               `json:"queued"` // Waiting for a runner lease, including a submitted Send.
	TurnEpoch   int64              `json:"turn_epoch,omitempty"`
	RunID       string             `json:"run_id,omitempty"`
	LeaseUntil  time.Time          `json:"lease_until,omitzero"`
	Input       *ThreadPrompt      `json:"input,omitempty"`
	Attachments []LeasedAttachment `json:"attachments,omitempty"`
}

type LeasedAttachment struct {
	ID  string `json:"id"`
	URI string `json:"uri"`
}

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
	// The runner's paired machine can stage reply documents before the turn closes.
	DeviceID       string `json:"device_id,omitempty"`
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
