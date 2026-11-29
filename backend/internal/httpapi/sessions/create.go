package sessions

import (
	"encoding/json"

	"github.com/wins/jaz/backend/internal/cloudsync"
	"github.com/wins/jaz/backend/internal/storage"
)

type CreateRequest struct {
	Slug      string `json:"slug,omitempty"`
	Title     string `json:"title,omitempty"`
	Runtime   string `json:"runtime,omitempty"`
	Agent     string `json:"agent,omitempty"`
	Directory string `json:"directory,omitempty"`
	Worktree  bool   `json:"worktree,omitempty"`
	// ArtifactSurface is fixed at creation: "chat" (default) or "canvas".
	ArtifactSurface string `json:"artifact_surface,omitempty"`

	Backend                  string                        `json:"backend,omitempty"`
	ModelProvider            string                        `json:"model_provider,omitempty"`
	CloudCredentialProfileID string                        `json:"cloud_credential_profile_id,omitempty"`
	ModelProfileID           string                        `json:"model_profile_id,omitempty"`
	Model                    string                        `json:"model,omitempty"`
	ReasoningEffort          string                        `json:"reasoning_effort,omitempty"`
	SpaceID                  string                        `json:"space_id,omitempty"`
	MachineID                string                        `json:"machine_id,omitempty"`
	ExecutorTarget           string                        `json:"executor_target,omitempty"`
	EnvironmentID            string                        `json:"environment_id,omitempty"`
	GitRepo                  string                        `json:"git_repo,omitempty"`
	GitBaseBranch            string                        `json:"git_base_branch,omitempty"`
	GitBranch                string                        `json:"git_branch,omitempty"`
	GitRepos                 []cloudsync.ThreadGitRepoSpec `json:"git_repos,omitzero"`
}

type InlineImage struct {
	MediaType string `json:"media_type,omitempty"`
	Base64    []byte `json:"base64,omitempty"`
}

type ThreadPrompt struct {
	Text           string                   `json:"text"`
	Images         []InlineImage            `json:"images,omitempty"`
	Contexts       []storage.MessageContext `json:"contexts,omitempty"`
	AttachmentIDs  []string                 `json:"attachment_ids,omitempty"`
	PlanRequested  bool                     `json:"plan_requested,omitempty"`
	GoalRequested  bool                     `json:"goal_requested,omitempty"`
	RequireSandbox bool                     `json:"require_sandbox,omitempty"`
}

type ThreadCreateRequest struct {
	CreateRequest
	SourceType      string        `json:"source_type,omitempty"`
	SourceID        string        `json:"source_id,omitempty"`
	InitialMessage  *ThreadPrompt `json:"initial_message,omitempty"`
	IdempotencyKey  *string       `json:"idempotency_key,omitempty"`
	ClientMessageID *string       `json:"client_message_id,omitempty"`
}

// A Local request can also carry the settings needed to start a native agent.
func CloudThreadCreateBody(raw json.RawMessage) json.RawMessage {
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(raw, &fields)
	body := make(map[string]json.RawMessage)
	for _, key := range []string{
		"title", "space_id", "model_profile_id", "model", "reasoning_effort", "source_type", "source_id",
		"executor_target", "machine_id", "environment_id", "git_repos", "git_repo", "git_base_branch", "git_branch",
		"initial_message", "idempotency_key", "client_message_id",
	} {
		if value, ok := fields[key]; ok {
			body[key] = value
		}
	}
	encoded, _ := json.Marshal(body)
	return encoded
}
