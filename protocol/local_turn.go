package protocol

import (
	"encoding/json"
	"time"
)

type LocalRunner struct {
	ActiveTurnID string `json:"active_turn_id,omitempty"`
	ThreadID     string `json:"thread_id"`
	RunnerID     string `json:"runner_id"`
	CanSteer     bool   `json:"can_steer,omitempty"`
}

type LocalLeasePoll struct {
	Runners []LocalRunner `json:"runners"`
}

type LocalLeaseOffers struct {
	Threads []string `json:"threads"`
}

type LocalTurnRequest struct {
	ActiveTurnID string `json:"active_turn_id,omitempty"`
	RunnerID     string `json:"runner_id"`
	ClaimNext    bool   `json:"claim_next"`
}

type LocalTurnLease struct {
	SpaceID     string             `json:"space_id,omitempty"`
	Commands    []SubmitTurn       `json:"commands,omitempty"`
	Turn        Turn               `json:"turn"`
	Replayed    bool               `json:"replayed"`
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
	RunnerID  string           `json:"runner_id"`
	AckIDs    []string         `json:"ack_ids,omitempty"`
	TurnEpoch int64            `json:"turn_epoch"`
	Events    []LocalTurnEvent `json:"events"`
}

type ToolExchange struct {
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
	Output    string          `json:"output"`
	IsError   bool            `json:"is_error,omitempty"`
}

type NativeStep struct {
	InputID string         `json:"input_id,omitempty"`
	Images  []Image        `json:"images,omitempty"`
	Tools   []ToolExchange `json:"tools,omitempty"`
}

type CompleteLocalTurnRequest struct {
	Steps     []NativeStep `json:"steps,omitempty"`
	Citations []Citation   `json:"citations,omitempty"`
	RunnerID  string       `json:"runner_id"`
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
