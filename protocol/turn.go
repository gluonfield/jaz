package protocol

import (
	"errors"
	"slices"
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

// NormalizeContent prepares the same prompt for admission and retry matching,
// before a host resolves attachments or adds delivery metadata.
func (p *ThreadPrompt) NormalizeContent() {
	p.Text = strings.TrimSpace(p.Text)
	p.Contexts = NormalizeMessageContexts(p.Contexts)
	p.AttachmentIDs = NormalizeAttachmentIDs(p.AttachmentIDs)
	for i := range p.Images {
		image := &p.Images[i]
		image.URL = strings.TrimSpace(image.URL)
		image.Base64 = strings.TrimSpace(image.Base64)
		image.MediaType = strings.TrimSpace(image.MediaType)
		image.Detail = strings.TrimSpace(image.Detail)
	}
}

// HasContent reports whether a normalized prompt can start a turn on its own.
func (p ThreadPrompt) HasContent() bool {
	return p.Text != "" || len(p.AttachmentIDs) > 0 || HasMessageContextContent(p.Contexts) ||
		slices.ContainsFunc(p.Images, func(image TurnImage) bool {
			return image.URL != "" || image.Base64 != ""
		})
}

func NormalizeAttachmentIDs(ids []string) []string {
	var out []string
	for _, id := range ids {
		if id = strings.TrimSpace(id); id != "" {
			out = append(out, id)
		}
	}
	return out
}

type SubmitTurn struct {
	ThreadPrompt
	ClientRequestID string `json:"client_request_id"`
	Mode            string `json:"mode,omitempty"`
	ExecutionMode   string `json:"execution_mode,omitempty"`
	ModelProfileID  string `json:"model_profile_id,omitempty"`
	ExecutorTarget  string `json:"executor_target,omitempty"`
	MachineID       string `json:"machine_id,omitempty"`
	DeviceGrantID   string `json:"device_grant_id,omitempty"`
	DeviceCwd       string `json:"device_cwd,omitempty"`
}

func (in *SubmitTurn) NormalizeMode() error {
	in.Mode = strings.ToLower(strings.TrimSpace(in.Mode))
	switch in.Mode {
	case "":
		in.Mode = "steer"
	case "steer", "queue":
	default:
		return errors.New("mode must be steer or queue")
	}
	return nil
}

type SteerTurn struct {
	SubmitTurn
}

type AgentInput struct {
	SteerTurn
	Message string `json:"message,omitempty"`
}

func (in *SteerTurn) Normalize() error {
	in.ClientRequestID = strings.TrimSpace(in.ClientRequestID)
	in.Mode = strings.ToLower(strings.TrimSpace(in.Mode))
	switch in.Mode {
	case "", "steer", "queue", "interrupt":
	default:
		return errors.New("mode must be steer, queue, or interrupt")
	}
	if len(in.Images) != 0 || len(in.AttachmentIDs) != 0 || in.GoalRequested {
		return errors.New("submit images, attachments and goals through the turns endpoint")
	}
	in.NormalizeContent()
	if !in.HasContent() {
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
	Status          string    `json:"status"`
	CreatedAt       time.Time `json:"created_at"`
}

type TurnSubmission struct {
	Turn     Turn `json:"turn"`
	Replayed bool `json:"replayed"`
	Queued   bool `json:"queued"`
}

func (s TurnSubmission) HTTPStatus() int {
	switch {
	case s.Replayed || s.Turn.Status == "steered":
		return 200
	case s.Queued || s.Turn.Status == "submitted":
		return 202
	default:
		return 201
	}
}

func (t Turn) Submission(replayed bool) TurnSubmission {
	return TurnSubmission{Turn: t, Replayed: replayed, Queued: t.TurnEpoch == 0 && t.Status == "queued"}
}

type InputResult struct {
	Mode            string `json:"mode"`
	Action          string `json:"action"`
	Turn            Turn   `json:"turn"`
	Replayed        bool   `json:"replayed"`
	Queued          bool   `json:"queued"`
	Signaled        bool   `json:"signaled"`
	ClientRequestID string `json:"client_request_id,omitempty"`
	CanceledTurn    *Turn  `json:"canceled_turn,omitempty"`
}

func (s TurnSubmission) InputResult(mode, action string, canceled *Turn) InputResult {
	result := InputResult{Mode: mode, Action: action, Turn: s.Turn, Replayed: s.Replayed, Queued: s.Queued, CanceledTurn: canceled}
	switch {
	case s.Turn.Status == "steered":
		result.Mode = "steer"
		result.Action = "steered"
		result.Signaled = true
		result.ClientRequestID = s.Turn.ClientRequestID
	case s.Queued:
		result.Action = "queued"
	case canceled != nil:
		result.Action = "interrupted_and_dispatched"
	}
	return result
}
