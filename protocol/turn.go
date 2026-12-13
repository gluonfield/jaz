package protocol

import (
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type TurnImage struct {
	URL       string `json:"url,omitempty"`
	MediaType string `json:"media_type,omitempty"`
	Base64    string `json:"base64,omitempty"`
	Detail    string `json:"detail,omitempty"`
}

type ThreadPrompt struct {
	Text           string           `json:"text"`
	Images         []TurnImage      `json:"images,omitempty"`
	Contexts       []MessageContext `json:"contexts,omitempty"`
	AttachmentIDs  []string         `json:"attachment_ids,omitempty"`
	PlanRequested  bool             `json:"plan_requested,omitempty"`
	GoalRequested  bool             `json:"goal_requested,omitempty"`
	RequireSandbox bool             `json:"require_sandbox,omitempty"`
}

type SubmitTurn struct {
	ThreadPrompt
	ClientRequestID string `json:"client_request_id"`
	ExecutionMode   string `json:"execution_mode,omitempty"`
	ModelProfileID  string `json:"model_profile_id,omitempty"`
	ExecutorTarget  string `json:"executor_target,omitempty"`
	MachineID       string `json:"machine_id,omitempty"`
	DeviceGrantID   string `json:"device_grant_id,omitempty"`
	DeviceCwd       string `json:"device_cwd,omitempty"`
}

type SteerTurn struct {
	SubmitTurn
	Mode string `json:"mode,omitempty"`
}

type AgentInput struct {
	SteerTurn
	Message string `json:"message,omitempty"`
}

func (in *SteerTurn) Normalize() error {
	in.Text = strings.TrimSpace(in.Text)
	in.ClientRequestID = strings.TrimSpace(in.ClientRequestID)
	in.Contexts = NormalizeMessageContexts(in.Contexts)
	in.Mode = strings.ToLower(strings.TrimSpace(in.Mode))
	switch in.Mode {
	case "", "steer", "queue", "interrupt":
	default:
		return errors.New("mode must be steer, queue, or interrupt")
	}
	if len(in.Images) != 0 || len(in.AttachmentIDs) != 0 || in.GoalRequested {
		return errors.New("submit images, attachments and goals through the turns endpoint")
	}
	if !HasMessageContent(in.Text, in.Contexts, nil) {
		return errors.New("message is required")
	}
	return nil
}

type Turn struct {
	ID              string    `json:"id"`
	ThreadID        string    `json:"thread_id"`
	OrgID           string    `json:"org_id,omitempty"`
	ActorUserID     string    `json:"actor_user_id"`
	ClientRequestID string    `json:"client_request_id"`
	TurnEpoch       int64     `json:"turn_epoch"`
	WorkerRelease   string    `json:"worker_release,omitempty"`
	Status          string    `json:"status"` // queued | running | completed | interrupted | failed
	CreatedAt       time.Time `json:"created_at"`
}

type TurnSubmission struct {
	Turn     Turn `json:"turn"`
	Replayed bool `json:"replayed"`
	Queued   bool `json:"queued"`
}

type QueuedPrompt struct {
	ThreadPrompt
	Action string   `json:"action,omitempty"`
	Quotes []string `json:"quotes,omitempty"`
}

type QueuedTurn struct {
	Turn
	Message QueuedPrompt `json:"message"`
}

type Queue struct {
	Queue          []QueuedTurn `json:"queue"`
	PendingSteers  []QueuedTurn `json:"pending_steers"`
	AllowedActions []string     `json:"allowed_actions"`
	Revision       string       `json:"revision"`
}

func QueueState(waiting, pending []QueuedTurn, writable, steer bool) Queue {
	if waiting == nil {
		waiting = []QueuedTurn{}
	}
	if pending == nil {
		pending = []QueuedTurn{}
	}
	actions := []string{}
	if writable {
		actions = append(actions, "edit", "delete", "reorder")
		if steer {
			actions = append(actions, "steer")
		}
	}
	state := Queue{Queue: waiting, PendingSteers: pending, AllowedActions: actions}
	data, _ := json.Marshal(state)
	state.Revision = ETag(data)
	return state
}
