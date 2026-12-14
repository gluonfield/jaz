package storage

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/media"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/prompt"
)

var ErrSessionNotFound = errors.New("session not found")

var ErrPromptUnconfirmed = errors.New("Jaz restarted before the agent confirmed it had this task")

// ErrThreadRunning reports a turn claim lost to a turn that already holds the
// thread, such as one its agent began on its own.
var ErrThreadRunning = errors.New("a turn holds the thread")

var ErrQueueChanged = errors.New("queued selection changed")

const (
	RuntimeACP       = "acp"
	LocalWorkspaceID = "local"
)

const (
	StatusIdle        = "idle"
	StatusRunning     = "running"
	StatusError       = "error"
	StatusInterrupted = "interrupted"
)

const (
	SourceLoopRun     = "loop_run"
	SourceSwarmWorker = "swarm_worker"
	SourceBot         = "bot"
	// SourceBotWorker tags a thread a bot started for background work; its
	// source id is the bot.
	SourceBotWorker = "bot_worker"
	// SourceBotMember tags the thread a bot takes its turns in for one group;
	// its source id is the bot.
	SourceBotMember    = "bot_member"
	SourceMemoryDream  = "memory_dream"
	SourceMemorySearch = "memory_search"
	SourceMemorySource = "memory_source"
	// SourceCloudLocalExec tags an internal local ACP execution runner bound to a
	// canonical Cloud thread ID stored in SourceID.
	SourceCloudLocalExec   = "cloud_local_exec"
	SourceRetiredNativeMCP = "native_mcp_context"

	// LegacySourceBrowserTask is retained only for persisted usage history.
	LegacySourceBrowserTask = "browser_task"
)

const (
	BlockTypeText              = "text"
	BlockTypeVoiceContext      = "voice_context"
	BlockTypeQuestionAnswer    = "question_answer"
	BlockTypeClientRequest     = "client_request"
	BlockTypeReasoning         = "reasoning"
	BlockTypeTool              = "tool"
	BlockTypeAttachment        = "attachment"
	BlockTypeQuote             = "quote"
	BlockTypeBrowserAnnotation = "browser_annotation"
	BlockTypeReply             = "reply"
)

func SessionStatusForACPState(state, stopReason string) string {
	if state == "cancelled" && stopReason == "server_shutdown" {
		return StatusInterrupted
	}
	switch state {
	case "starting", "running":
		return StatusRunning
	case "idle", "cancelled":
		return StatusIdle
	case "failed", "interrupted":
		return StatusError
	default:
		return ""
	}
}

type RuntimeRef struct {
	ExecutionMode            string `json:"execution_mode,omitempty"`
	CloudCredentialProfileID string `json:"cloud_credential_profile_id,omitempty"`
	Type                     string `json:"type"`
	Agent                    string `json:"agent,omitempty"`
	SessionID                string `json:"session_id,omitempty"`
	Cwd                      string `json:"cwd,omitempty"`
	ProjectPath              string `json:"project_path,omitempty"`
	ArtifactSurface          string `json:"artifact_surface,omitempty"`
	MCPServerPolicy          string `json:"mcp_server_policy,omitempty"`
	DeferredMCPTools         *bool  `json:"deferred_mcp_tools,omitempty"`
	// AdditionalDirectories are the session's further working directories
	// beside Cwd.
	AdditionalDirectories []RuntimeDirectory `json:"additional_directories,omitempty"`
}

// RuntimeDirectory is a further working directory of a session. ProjectPath is
// the checkout a managed worktree in Cwd was made from.
type RuntimeDirectory struct {
	Cwd         string `json:"cwd"`
	ProjectPath string `json:"project_path,omitempty"`
}

// Usage follows provider-facing token vocabulary: InputTokens includes cache
// reads/writes when the runtime reports them that way. Cache fields remain as
// details, not extra components to add on top of input.
type Usage struct {
	InputTokens           int64 `json:"input_tokens,omitempty"`
	CachedInputTokens     int64 `json:"cached_input_tokens,omitempty"` // cache reads
	CachedWriteTokens     int64 `json:"cached_write_tokens,omitempty"`
	OutputTokens          int64 `json:"output_tokens,omitempty"`
	ReasoningOutputTokens int64 `json:"reasoning_output_tokens,omitempty"`
	TotalTokens           int64 `json:"total_tokens,omitempty"`
	// ContextTokens is the live context size after the most recent turn;
	// stores replace it on each usage write instead of accumulating.
	ContextTokens int64 `json:"context_tokens,omitempty"`
	// ContextWindowTokens is the model's context window as reported by the
	// runtime (e.g. usage_update "size"); replaced like ContextTokens, zero
	// when the runtime doesn't report it.
	ContextWindowTokens int64 `json:"context_window_tokens,omitempty"`
}

type UsageEvent struct {
	SessionID     string `json:"session_id"`
	Runtime       string `json:"runtime"`
	Agent         string `json:"agent,omitempty"`
	ModelProvider string `json:"model_provider,omitempty"`
	Model         string `json:"model,omitempty"`
	Usage         Usage  `json:"usage"`
	Source        string `json:"source,omitempty"`
	// SourceType is the originating session's source type, empty for interactive chat.
	SourceType string    `json:"source_type,omitempty"`
	CreatedAt  time.Time `json:"created_at"`
}

const (
	UsageEventSourceTurn          = "turn"
	UsageEventSourceSessionImport = "session_import"
)

// ComponentTotal is the full processed-token count for a turn. Cache detail
// fields are already included in InputTokens.
func (u Usage) ComponentTotal() int64 {
	return u.InputTokens + u.OutputTokens
}

func (u Usage) IsZero() bool {
	return u == Usage{}
}

func (u Usage) Countable() bool {
	return u.InputTokens+u.CachedInputTokens+u.CachedWriteTokens+
		u.OutputTokens+u.ReasoningOutputTokens+u.TotalTokens > 0
}

type Session struct {
	ID                     string          `json:"id"`
	Slug                   string          `json:"slug"`
	Title                  string          `json:"title,omitempty"`
	ManualTitle            bool            `json:"manual_title,omitempty"`
	TitleLocked            bool            `json:"title_locked,omitempty"`
	ParentID               string          `json:"parent_id,omitempty"`
	Status                 string          `json:"status"`
	Turn                   *Turn           `json:"turn,omitempty"`
	Error                  string          `json:"error,omitempty"`
	Runtime                string          `json:"runtime"`
	RuntimeRef             *RuntimeRef     `json:"runtime_ref,omitempty"`
	ModelProvider          string          `json:"model_provider,omitempty"`
	Model                  string          `json:"model,omitempty"`
	ReasoningEffort        string          `json:"reasoning_effort,omitempty"`
	Goal                   *goal.State     `json:"goal,omitempty"`
	Usage                  Usage           `json:"usage,omitempty"`
	QueuedMessages         []QueuedMessage `json:"queued_messages,omitempty"`
	PendingSteer           *QueuedMessage  `json:"pending_steer_message,omitempty"`
	SourceType             string          `json:"source_type,omitempty"`
	SourceID               string          `json:"source_id,omitempty"`
	WorkspaceID            string          `json:"workspace_id,omitempty"`
	SpaceID                string          `json:"space_id,omitempty"`
	Visibility             string          `json:"visibility,omitempty"`
	RunID                  string          `json:"run_id,omitempty"`
	OwnerUserID            string          `json:"owner_user_id,omitempty"`
	PersonalSourcesEnabled bool            `json:"personal_sources_enabled,omitempty"`
	Backend                string          `json:"backend,omitempty"`
	Archived               bool            `json:"archived,omitempty"`
	Pinned                 bool            `json:"pinned,omitempty"`
	CreatedAt              time.Time       `json:"created_at"`
	UpdatedAt              time.Time       `json:"updated_at"`
	LastAttentionAt        time.Time       `json:"last_attention_at"`
	// CompletedAt is when the thread's last successful turn ended, and
	// CompletedTurnStartedAt when it started.
	CompletedAt            time.Time `json:"completed_at,omitzero"`
	CompletedTurnStartedAt time.Time `json:"completed_turn_started_at,omitzero"`
	// PromptDigest records what the thread's agent was shown of its own
	// prompt and notes, as of its last successful turn whose prompt the agent
	// took, in the form its turn note writes; empty when unknown.
	PromptDigest string `json:"prompt_digest,omitempty"`
	Unread       bool   `json:"unread,omitempty"`

	Transcript *TranscriptCheckpoint `json:"-"`
}

// Owner is the thread a thread works for: the bot whose subtask, group seat
// or routine run it is, or else itself.
func (s Session) Owner() string {
	switch s.SourceType {
	case SourceBotWorker, SourceBotMember:
		return s.SourceID
	case SourceLoopRun:
		return s.ParentID
	}
	return s.ID
}

func (s Session) PresentsToUser() bool {
	return s.SourceType != SourceBotMember && (s.Turn == nil || s.Turn.Output == nil || s.Turn.Output.ReplyTo == "")
}

type Turn struct {
	DispatchID      string          `json:"-"`
	SwarmAuthorized bool            `json:"swarm_authorized,omitempty"`
	StartedAt       time.Time       `json:"started_at,omitzero"`
	ContinuationOf  time.Time       `json:"continuation_of,omitzero"`
	PlanRequested   bool            `json:"plan_requested,omitempty"`
	GoalRequested   bool            `json:"goal_requested,omitempty"`
	ActiveOperation string          `json:"active_operation,omitempty"`
	ParentVisible   bool            `json:"parent_visible,omitempty"`
	NotifyParent    bool            `json:"notify_parent,omitempty"`
	AllowSilence    bool            `json:"allow_silence,omitempty"`
	Output          *TurnOutput     `json:"output,omitempty"`
	PendingMessage  *QueuedMessage  `json:"pending_message,omitempty"`
	NextAgent       *AgentSelection `json:"next_agent,omitempty"`
	// Prompt records prepared input and its delivery state, separate from
	// the user-facing transcript and the queue claim that preceded it.
	Prompt *TurnPrompt `json:"prompt,omitempty"`
	// Steers are the prepared messages sent into the running turn that its
	// agent has not taken in yet, oldest first. A restart sends them on.
	Steers         []TurnPrompt `json:"steers,omitempty"`
	AdmittedSteers []TurnPrompt `json:"native_steers,omitempty"`
	// ParentOutput is the output of the parent turn this one's result opens:
	// the exchange with another bot the parent was answering when it started
	// this turn.
	ParentOutput *TurnOutput `json:"parent_output,omitempty"`
	// PromptDigest records what the thread's agent holds of its own prompt
	// and notes once this turn has started.
	PromptDigest string `json:"prompt_digest,omitempty"`
	// Retries counts the continuations Jaz has sent after provider failures
	// ended this turn's earlier prompts.
	Retries int `json:"retries,omitempty"`
	// Owes are whom the turn's result goes to besides its own parent and bot,
	// for background work it reports on.
	Owes []Recipient `json:"owes,omitempty"`
}

// Recipient is whom a turn's result goes to: the thread's parent, in the
// exchange with the bot ReplyTo when it names one, or else the bot ReplyTo.
type Recipient struct {
	Parent  bool   `json:"parent,omitempty"`
	ReplyTo string `json:"reply_to,omitempty"`
	Hops    int    `json:"hops,omitempty"`
}

// Recipients is whom the turn's result goes to: its own parent and bot, then
// those it owes.
func (t Turn) Recipients() []Recipient {
	var own []Recipient
	if t.NotifyParent {
		own = append(own, Recipient{Parent: true, ReplyTo: t.ParentOutput.to(), Hops: t.ParentOutput.hops()})
	}
	if bot := t.Output.to(); bot != "" {
		own = append(own, Recipient{ReplyTo: bot, Hops: t.Output.Hops})
	}
	return append(own, t.Owes...)
}

// Owed is what the turn owes whoever waits for its result. The turn in which
// the agent reports on work this one left running owes the same; a routine
// run closes with its turn, so that turn reports to its bot without it.
func (t Turn) Owed() Turn {
	return Turn{ParentVisible: t.ParentVisible, NotifyParent: t.NotifyParent, ParentOutput: t.ParentOutput, Output: t.Output.Continuation(), Owes: slices.Clone(t.Owes)}
}

// Owing is t also owing whom owed owes. Its own parent and bot take those of
// owed when t has none; any other recipient goes to Owes.
func (t Turn) Owing(owed Turn) Turn {
	t.ParentVisible = t.ParentVisible || owed.ParentVisible
	if !t.NotifyParent && owed.NotifyParent {
		t.NotifyParent, t.ParentOutput = true, owed.ParentOutput
	}
	if t.Output == nil {
		t.Output = owed.Output
	}
	for _, recipient := range owed.Recipients() {
		if !slices.ContainsFunc(t.Recipients(), recipient.same) {
			t.Owes = append(t.Owes, recipient)
		}
	}
	return t
}

func (r Recipient) same(other Recipient) bool {
	return r.Parent == other.Parent && r.ReplyTo == other.ReplyTo
}

// An empty prompt state means its input has never been handed to a transport.
type PromptState string

const (
	PromptSending   PromptState = "sending"
	PromptConfirmed PromptState = "confirmed"
)

type TurnPrompt struct {
	Input           *prompt.Input            `json:"input,omitempty"`
	ProviderBlocks  []json.RawMessage        `json:"provider_blocks,omitempty"`
	ProviderContext *protocol.ACPTurnContext `json:"provider_context,omitempty"`
	State           PromptState              `json:"state,omitempty"`
	Message         string                   `json:"message"`
	Attachments     []Attachment             `json:"attachments,omitempty"`
}

// TurnUpdate is what input reaching a running turn changes in it.
type TurnUpdate struct {
	QueuedSteer                                *QueuedMessage
	InputEvent                                 *protocol.Event
	GoalRequested, ParentVisible, NotifyParent bool
	// User makes the turn answer the user, whose words it took in, as a turn
	// their message started does, ending the bot-to-bot exchange it was part
	// of.
	User bool
	// Steer joins the turn's Steers.
	Steer         *TurnPrompt
	AdmittedSteer *TurnPrompt
}

type TurnOutput struct {
	ReplyTo string   `json:"reply_to,omitempty"`
	Replies []string `json:"replies,omitempty"`
	// Run is the routine run the turn does; the turn's end finishes it.
	Run string `json:"run,omitempty"`
	// Hops counts the messages bots sent each other, without the user
	// writing, that led to this turn.
	Hops int `json:"hops,omitempty"`
	// User records that the turn began with a message shown as the user's
	// that no agent sent.
	User bool `json:"user,omitempty"`
	// Shown records that the turn sent a message or saved a view for its own chat.
	Shown bool `json:"shown,omitempty"`
	// Done are the commitments the replies deliver; they close as the replies
	// reach ReplyTo.
	Done []int64 `json:"done,omitempty"`
}

// Continuation is the output of a later turn that goes on answering the bot
// or the person this turn answers; nil when it answers neither. A routine run
// closes with its turn, so a later turn answers its bot without it.
func (o *TurnOutput) Continuation() *TurnOutput {
	if o == nil || o.ReplyTo == "" && !o.User {
		return nil
	}
	return &TurnOutput{ReplyTo: o.ReplyTo, Hops: o.Hops, User: o.User}
}

// to is the bot this output answers.
func (o *TurnOutput) to() string {
	if o == nil {
		return ""
	}
	return o.ReplyTo
}

func (o *TurnOutput) hops() int {
	if o == nil {
		return 0
	}
	return o.Hops
}

// LoopRun is the routine run a turn with this output does, if any.
func (o *TurnOutput) LoopRun() string {
	if o == nil {
		return ""
	}
	return o.Run
}

// TurnDelivery is a message queued for a thread's next turn. A finished
// turn's delivery to a thread that is archived or gone queues its Fallback in
// the finished thread, or else is dropped: nobody is left to tell.
type TurnDelivery struct {
	SessionID string
	Message   QueuedMessage
	// Closes are the commitments that close as done once the message is
	// queued.
	Closes   []int64
	Fallback *QueuedMessage
}

type FeedItem struct {
	ID        string
	Slug      string
	Title     string
	ParentID  string
	ReplyText string
	ReplyAt   time.Time
}

func MarkSessionAttention(session *Session, at time.Time) {
	if at.IsZero() {
		at = time.Now().UTC()
	}
	session.LastAttentionAt = at
}

func SessionAttentionAt(session Session) time.Time {
	if !session.LastAttentionAt.IsZero() {
		return session.LastAttentionAt
	}
	if !session.UpdatedAt.IsZero() {
		return session.UpdatedAt
	}
	return session.CreatedAt
}

type Block struct {
	Type       string      `json:"type"`
	Role       string      `json:"role,omitempty"`
	Text       string      `json:"text,omitempty"`
	Comment    string      `json:"comment,omitempty"`
	ID         string      `json:"id,omitempty"`
	RequestID  string      `json:"request_id,omitempty"`
	Name       string      `json:"name,omitempty"`
	URI        string      `json:"uri,omitempty"`
	MimeType   string      `json:"mime_type,omitempty"`
	Size       int64       `json:"size,omitempty"`
	ServerPath string      `json:"server_path,omitempty"`
	InputJSON  string      `json:"input_json,omitempty"`
	Result     string      `json:"result,omitempty"`
	MediaRefs  []media.Ref `json:"media_refs,omitempty"`
}

type Message struct {
	Receipt       *TurnReceipt  `json:"-"`
	ProviderInput *prompt.Input `json:"-"`
	ThreadID      string        `json:"thread_id,omitempty"`
	Seq           int64         `json:"seq"`
	Role          string        `json:"role"`
	Content       string        `json:"content"`
	Reasoning     string        `json:"reasoning,omitempty"`
	Blocks        []Block       `json:"blocks"`
	CreatedAt     time.Time     `json:"created_at"`
	// FromUser explicitly records human authorship; unmarked messages never
	// count as user activity.
	FromUser         bool   `json:"from_user,omitempty"`
	ActorUserID      string `json:"actor_user_id,omitempty"`
	ActorDisplayName string `json:"actor_display_name,omitempty"`
	ActorEmail       string `json:"actor_email,omitempty"`
	// Reactions is read from its own table and never stored with the message.
	Reactions []Reaction `json:"reactions,omitempty"`
}

type CreateSession struct {
	Slug            string
	Title           string
	TitleLocked     bool
	ParentID        string
	Runtime         string
	RuntimeRef      *RuntimeRef
	ModelProvider   string
	Model           string
	ReasoningEffort string
	SourceType      string
	SourceID        string
	WorkspaceID     string
	SpaceID         string
	// Commitment is the open commitment of the bot SourceID that the thread
	// serves.
	Commitment int64
}

type SessionFilter struct {
	Query           string
	WorkspaceID     string
	After           *SessionPosition
	ParentID        string
	ParentOnly      bool
	RootOnly        bool
	Runtime         string
	IncludeChildren bool
	SourceType      string
	SourceID        string
	IncludeSourced  bool
	// UpdatedSince selects only sessions updated strictly after this time.
	UpdatedSince time.Time
	// Archived selects only archived sessions; by default they are excluded.
	Archived bool
	Limit    int
}

type SessionPluginView struct {
	ID          string
	WorkspaceID string
	Title       string
	Status      string
	UpdatedAt   time.Time
	Folder      string
	Seq         int64
	Reference   string
	File        string
}

type SessionPosition struct {
	AttentionAt time.Time
	ID          string
}

func SessionMatchesFilter(session Session, filter SessionFilter) bool {
	if filter.WorkspaceID != "" {
		ws := session.WorkspaceID
		if ws == "" {
			ws = LocalWorkspaceID
		}
		if ws != filter.WorkspaceID {
			return false
		}
	}
	if filter.Query != "" && !strings.Contains(strings.ToLower(session.Title+"\n"+session.Slug), strings.ToLower(filter.Query)) {
		return false
	}
	if filter.After != nil {
		at := SessionAttentionAt(session).UnixMilli()
		after := filter.After.AttentionAt.UnixMilli()
		if at > after || (at == after && session.ID <= filter.After.ID) {
			return false
		}
	}
	if filter.RootOnly && session.ParentID != "" {
		return false
	}
	if filter.ParentOnly && session.ParentID != filter.ParentID {
		return false
	}
	if !filter.IncludeChildren && !filter.ParentOnly && !filter.RootOnly && filter.ParentID == "" && session.ParentID != "" {
		return false
	}
	if filter.ParentID != "" && session.ParentID != filter.ParentID {
		return false
	}
	if filter.Runtime != "" && session.Runtime != filter.Runtime {
		return false
	}
	if filter.SourceType != "" && session.SourceType != filter.SourceType {
		return false
	}
	if filter.SourceID != "" && session.SourceID != filter.SourceID {
		return false
	}
	if filter.SourceType == "" && filter.SourceID == "" && !filter.IncludeSourced && session.SourceType != "" {
		return false
	}
	if !filter.UpdatedSince.IsZero() && !session.UpdatedAt.After(filter.UpdatedSince) {
		return false
	}
	return session.Archived == filter.Archived
}
