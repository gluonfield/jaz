// Package projectoverview derives a Local project's live overview: its status
// canvas, coordinator, thread tree, routines, artifacts and files, in Jaz
// Cloud's overview contract.
package projectoverview

import (
	"time"

	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/projects"
)

// The overview's thread states.
const (
	StateWorking        = "working"
	StateNeedsAttention = "needs_attention"
	StateReadyForReview = "ready_for_review"
	StateIdle           = "idle"
	StateResolved       = "resolved"
)

type Overview struct {
	Project      projects.View          `json:"project"`
	StatusCanvas *projects.StatusCanvas `json:"status_canvas,omitempty"`
	Coordinator  *Coordinator           `json:"coordinator,omitempty"`
	Threads      []Thread               `json:"threads"`
	Routines     []Routine              `json:"routines"`
	Artifacts    []Artifact             `json:"artifacts"`
	Files        []File                 `json:"files"`
	Counts       Counts                 `json:"counts"`
}

type Tool struct {
	ID        string    `json:"id"`
	Tool      string    `json:"tool"`
	Title     string    `json:"title,omitempty"`
	Kind      string    `json:"kind,omitempty"`
	Status    string    `json:"status"`
	StartedAt time.Time `json:"started_at,omitzero"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
}

type Subagent struct {
	ID        string    `json:"id"`
	Title     string    `json:"title,omitempty"`
	Status    string    `json:"status"`
	StartedAt time.Time `json:"started_at,omitzero"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
}

type TodoItem struct {
	Content string `json:"content"`
	Status  string `json:"status"`
}

type Todo struct {
	Completed   int        `json:"completed"`
	InProgress  int        `json:"in_progress"`
	Pending     int        `json:"pending"`
	Total       int        `json:"total"`
	Explanation string     `json:"explanation,omitempty"`
	Items       []TodoItem `json:"items,omitempty"`
}

// Worker is what a thread's agent is doing in its latest turn.
type Worker struct {
	Status          string     `json:"status"`
	Thinking        bool       `json:"thinking,omitempty"`
	Executor        string     `json:"executor,omitempty"`
	ActiveTool      *Tool      `json:"active_tool,omitempty"`
	RecentTools     []Tool     `json:"recent_tools,omitempty"`
	ActiveSubagents []Subagent `json:"active_subagents,omitempty"`
}

type ChildTally struct {
	Done    int `json:"done"`
	Working int `json:"working"`
	Total   int `json:"total"`
}

type Thread struct {
	ID              string      `json:"id"`
	Title           string      `json:"title"`
	Status          string      `json:"status"`
	OverviewState   string      `json:"overview_state"`
	ParentThreadID  string      `json:"parent_thread_id,omitempty"`
	SourceType      string      `json:"source_type,omitempty"`
	SourceID        string      `json:"source_id,omitempty"`
	OwnerUserID     string      `json:"owner_user_id,omitempty"`
	Agent           string      `json:"agent,omitempty"`
	Model           string      `json:"model,omitempty"`
	ReasoningEffort string      `json:"reasoning_effort,omitempty"`
	Unread          bool        `json:"unread,omitempty"`
	Pinned          bool        `json:"pinned,omitempty"`
	Archived        bool        `json:"archived,omitempty"`
	LatestEventSeq  int64       `json:"latest_event_seq"`
	CreatedAt       time.Time   `json:"created_at"`
	UpdatedAt       time.Time   `json:"updated_at"`
	LastAttentionAt time.Time   `json:"last_attention_at,omitzero"`
	CompletedAt     *time.Time  `json:"completed_at,omitempty"`
	Worker          *Worker     `json:"worker,omitempty"`
	Todo            Todo        `json:"todo"`
	ChildTally      *ChildTally `json:"child_tally,omitempty"`
	Children        []Thread    `json:"children,omitempty"`
}

type Coordinator struct {
	BotID           string      `json:"bot_id"`
	ThreadID        string      `json:"thread_id"`
	Name            string      `json:"name"`
	Avatar          bots.Avatar `json:"avatar"`
	Agent           string      `json:"agent,omitempty"`
	Model           string      `json:"model,omitempty"`
	ReasoningEffort string      `json:"reasoning_effort,omitempty"`
	Status          string      `json:"status"`
	Thinking        bool        `json:"thinking,omitempty"`
	Unread          bool        `json:"unread,omitempty"`
	Preview         string      `json:"preview,omitempty"`
	Worker          *Worker     `json:"worker,omitempty"`
	Todo            Todo        `json:"todo"`
	UpdatedAt       time.Time   `json:"updated_at"`
}

type Artifact struct {
	ID           string    `json:"id"`
	Kind         string    `json:"kind"`
	Title        string    `json:"title"`
	Description  string    `json:"description,omitempty"`
	ThreadID     string    `json:"thread_id,omitempty"`
	AppID        string    `json:"app_id,omitempty"`
	ArtifactType string    `json:"artifact_type,omitempty"`
	Path         string    `json:"path,omitempty"`
	Version      int       `json:"version,omitempty"`
	CreatedBy    string    `json:"created_by,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// File is a project file; Local files keep no revisions.
type File struct {
	projects.Node
	Revision int64 `json:"revision"`
}

type Routine struct {
	loops.Loop
	EffectiveStatus string `json:"effective_status"`
	Running         bool   `json:"running"`
}

type Counts struct {
	TotalThreads   int `json:"total_threads"`
	WorkingThreads int `json:"working_threads"`
	ReadyForReview int `json:"ready_for_review"`
	NeedsAttention int `json:"needs_attention"`
	IdleThreads    int `json:"idle_threads"`
	Resolved       int `json:"resolved"`
	Routines       int `json:"routines"`
	ActiveRoutines int `json:"active_routines"`
	Files          int `json:"files"`
	Artifacts      int `json:"artifacts"`
}
