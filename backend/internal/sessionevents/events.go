package sessionevents

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/wins/jaz/backend/internal/goal"
	"github.com/wins/jaz/backend/internal/messagepayload"
)

const (
	TypeVoiceMessage     = "voice_message"
	TypeVoiceDiagnostic  = "voice_diagnostic"
	TypeAgentSession     = "agent_session"
	TypeAgentTask        = "agent_task"
	TypeArtifact         = "artifact"
	TypeSession          = "session"
	TypeQueueUpdated     = "queue_updated"
	TypeTurnFinished     = "turn_finished"
	TypeLoopCreated      = "loop_created"
	TypeBotActivity      = "bot_activity"
	TypeAgentSwitch      = "agent_switch"
	TypeRoomMessage      = "room_message"
	TypeMCPApp           = "mcp_app"
	TypeSideChatMessage  = "side_chat_message"
	TypeProviderSubagent = "provider_subagent"
	TypeGoalUpdate       = "goal_update"
	TypeGoalClear        = "goal_clear"
	TypeACPMessage       = "acp_message"
	TypeACPThought       = "acp_thought"
	// TypeMessageReactionsUpdated is sent live and never stored: history
	// carries each message's reactions as they stand.
	TypeMessageReactionsUpdated = "message_reactions_updated"
)

// OutsideAgentTranscript are events Jaz records beside an agent; they never reach its native session.
var OutsideAgentTranscript = []string{TypeQueueUpdated, TypeAgentSession, TypeVoiceMessage, TypeVoiceDiagnostic, TypeAgentSwitch, TypeBotActivity}

type VoiceMessage struct {
	ID     string    `json:"id"`
	CallID string    `json:"call_id"`
	Role   string    `json:"role"`
	Text   string    `json:"text"`
	At     time.Time `json:"at"`
}

type Event struct {
	Voice            *VoiceMessage          `json:"voice,omitempty"`
	SourceSeq        int64                  `json:"source_seq,omitempty"`
	Seq              int64                  `json:"seq,omitempty"`
	SessionID        string                 `json:"session_id"`
	Type             string                 `json:"type"`
	Content          string                 `json:"content,omitempty"`
	ACP              *ACPEvent              `json:"acp,omitempty"`
	Plan             *PlanEvent             `json:"plan,omitempty"`
	Goal             *GoalEvent             `json:"goal,omitempty"`
	Permission       *ACPPermission         `json:"permission,omitempty"`
	Artifact         *PresentationEvent     `json:"artifact,omitempty"`
	LoopCreated      *LoopCreatedEvent      `json:"loop_created,omitempty"`
	BotActivity      *BotActivityEvent      `json:"bot_activity,omitempty"`
	RoomMessage      *RoomMessageEvent      `json:"room_message,omitempty"`
	MCPApp           *MCPAppEvent           `json:"mcp_app,omitempty"`
	SideChat         *SideChatEvent         `json:"side_chat,omitempty"`
	AgentSession     *AgentSession          `json:"agent_session,omitempty"`
	AgentTask        *AgentTask             `json:"agent_task,omitempty"`
	ProviderSubagent *ProviderSubagentEvent `json:"provider_subagent,omitempty"`
	At               time.Time              `json:"at"`
	ProjectionKey    string                 `json:"projection_key,omitempty"`
	ProjectionOp     string                 `json:"projection_op,omitempty"`
	*MessageReactions
}

// MessageReactions is what a message's reactions now are, under the ID clients
// react to it by. It is the body of a reactions update and rides on a history
// event that is shown as a message.
type MessageReactions struct {
	MessageID string                    `json:"message_id"`
	Reactions []messagepayload.Reaction `json:"reactions"`
}

type SideChatEvent struct {
	ID              string                          `json:"id"`
	Command         string                          `json:"command,omitempty"`
	ParentSessionID string                          `json:"parent_session_id,omitempty"`
	ThreadID        string                          `json:"thread_id,omitempty"`
	Role            string                          `json:"role"`
	Content         string                          `json:"content"`
	Status          string                          `json:"status,omitempty"`
	Contexts        []messagepayload.MessageContext `json:"contexts,omitempty"`
	Attachments     []messagepayload.Attachment     `json:"attachments,omitempty"`
}

type ProviderSubagentEvent struct {
	Provider        string                 `json:"provider,omitempty"`
	ID              string                 `json:"id"`
	ThreadID        string                 `json:"thread_id,omitempty"`
	ParentID        string                 `json:"parent_id,omitempty"`
	Name            string                 `json:"name,omitempty"`
	Task            string                 `json:"task,omitempty"`
	Role            string                 `json:"role,omitempty"`
	Status          ProviderSubagentStatus `json:"status,omitempty"`
	Summary         string                 `json:"summary,omitempty"`
	Prompt          string                 `json:"prompt,omitempty"`
	Model           string                 `json:"model,omitempty"`
	ReasoningEffort string                 `json:"reasoning_effort,omitempty"`
	StartedAtMs     int64                  `json:"started_at_ms,omitempty"`
	CompletedAtMs   int64                  `json:"completed_at_ms,omitempty"`
}

// ProviderSubagentStatus is where a provider's subagent stands: running, or
// ended as completed, failed or cancelled. Empty reports no change.
type ProviderSubagentStatus string

const (
	SubagentRunning   ProviderSubagentStatus = "running"
	SubagentCompleted ProviderSubagentStatus = "completed"
	SubagentFailed    ProviderSubagentStatus = "failed"
	SubagentCancelled ProviderSubagentStatus = "cancelled"
)

// UnmarshalJSON reads the words Codex and Claude send, and older rows hold,
// as one of the four. Codex reports an interrupted agent as such, so one it
// shut down or closed ended normally. A word not listed is one still at work.
func (s *ProviderSubagentStatus) UnmarshalJSON(data []byte) error {
	var raw string
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "":
		*s = ""
	case "completed", "done", "shutdown", "stopped", "closed":
		*s = SubagentCompleted
	case "failed", "error", "errored", "not_found":
		*s = SubagentFailed
	case "cancelled", "canceled", "interrupted":
		*s = SubagentCancelled
	default:
		*s = SubagentRunning
	}
	return nil
}

func (s ProviderSubagentStatus) Ended() bool {
	return s == SubagentCompleted || s == SubagentFailed || s == SubagentCancelled
}

type ArtifactEvent struct {
	Title           string   `json:"title"`
	WidgetCode      string   `json:"widget_code"`
	LoadingMessages []string `json:"loading_messages,omitempty"`
	ArtifactType    string   `json:"artifact_type,omitempty"`
	// Data is what a plugin's view draws; the view reads it as window.data.
	Data json.RawMessage `json:"data,omitempty"`
}

// MCPAppEvent shows an MCP App in the thread: an agent called a tool its
// server links to a UI, which renders with the call's arguments and result.
// Like PresentationEvent it round-trips through the content column. Jaz marks
// every view it displays Presented; stored events without it predate that.
type MCPAppEvent struct {
	ServerID  string          `json:"server_id"`
	Tool      string          `json:"tool"`
	Presented bool            `json:"presented,omitempty"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
	Result    json.RawMessage `json:"result"`
}

// LoopCreatedEvent renders a card in the thread when a loop is created, linking
// to the loop and to any boards its widget was pinned to. Like PresentationEvent it
// has no dedicated storage column: it round-trips through the content column.
type LoopCreatedEvent struct {
	LoopID    string         `json:"loop_id"`
	LoopName  string         `json:"loop_name"`
	Schedule  string         `json:"schedule,omitempty"`
	Timezone  string         `json:"timezone,omitempty"`
	NextRunAt time.Time      `json:"next_run_at,omitzero"`
	Agent     string         `json:"agent,omitempty"`
	Status    string         `json:"status,omitempty"`
	Boards    []LoopBoardRef `json:"boards,omitempty"`
}

// BotActivityEvent is a one-line row in a bot's thread naming what woke the
// bot or what it did: a routine, a message to or from another bot, a group
// chat turn, or a change to its AGENTS.md or MEMORY.md.
type BotActivityEvent struct {
	Kind  string `json:"kind"`
	Label string `json:"label"`
	// Text is what a message between bots said.
	Text string `json:"text,omitempty"`
}

// RoomMessageEvent is one message in a group chat, spoken by the user or a
// member bot.
type RoomMessageEvent struct {
	Speaker     string                      `json:"speaker"`
	BotID       string                      `json:"bot_id,omitempty"`
	Name        string                      `json:"name"`
	Text        string                      `json:"text"`
	Attachments []messagepayload.Attachment `json:"attachments,omitempty"`
	// Task is the change to the bot's tasks written with the message.
	Task *TaskChange `json:"task,omitempty"`
	// Answers is when the person-started turn the bot sent it in began.
	Answers time.Time `json:"answers,omitzero"`
}

// TaskChange is what a bot's message did to its tasks: delivered those in
// IDs as completed, asked the user about one (waiting_for_user), or stopped
// one.
type TaskChange struct {
	IDs    []int64 `json:"ids"`
	Status string  `json:"status"`
}

type LoopBoardRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (e *Event) NormalizePayload() {
	if e == nil {
		return
	}
	switch e.Type {
	case TypeVoiceMessage:
		if e.Voice == nil && e.Content != "" {
			var message VoiceMessage
			if json.Unmarshal([]byte(e.Content), &message) == nil && message.ID != "" {
				e.Voice = &message
			}
		}
		if e.Voice != nil {
			e.Content = ""
		}
	case TypeAgentSession:
		if e.AgentSession == nil && e.Content != "" {
			var state AgentSession
			if json.Unmarshal([]byte(e.Content), &state) == nil {
				e.AgentSession = &state
			}
		}
		if e.AgentSession != nil {
			e.Content = ""
		}
	case TypeAgentTask:
		if e.AgentTask == nil && e.Content != "" {
			var task AgentTask
			if json.Unmarshal([]byte(e.Content), &task) == nil && task.ID != "" {
				e.AgentTask = &task
			}
		}
		if e.AgentTask != nil {
			e.Content = ""
		}
	case TypeArtifact:
		if e.Artifact != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var artifact PresentationEvent
		if err := json.Unmarshal([]byte(e.Content), &artifact); err == nil {
			e.Artifact = &artifact
			e.Content = ""
		}
	case TypeLoopCreated:
		if e.LoopCreated != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var loop LoopCreatedEvent
		if err := json.Unmarshal([]byte(e.Content), &loop); err == nil && loop.LoopID != "" {
			e.LoopCreated = &loop
			e.Content = ""
		}
	case TypeBotActivity:
		decodeContent(e, &e.BotActivity)
	case TypeRoomMessage:
		decodeContent(e, &e.RoomMessage)
	case TypeMCPApp:
		if e.MCPApp != nil {
			e.Content = ""
			return
		}
		var app MCPAppEvent
		if err := json.Unmarshal([]byte(e.Content), &app); err == nil && app.ServerID != "" && app.Tool != "" {
			e.MCPApp = &app
			e.Content = ""
		}
	case TypeProviderSubagent:
		if e.ProviderSubagent != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var subagent ProviderSubagentEvent
		if err := json.Unmarshal([]byte(e.Content), &subagent); err == nil && subagent.ID != "" {
			e.ProviderSubagent = &subagent
			e.Content = ""
		}
	case TypeSideChatMessage:
		if e.SideChat != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var side SideChatEvent
		if err := json.Unmarshal([]byte(e.Content), &side); err == nil && side.ID != "" {
			e.SideChat = &side
			e.Content = ""
		}
	case TypeGoalUpdate:
		if e.Goal != nil {
			e.Content = ""
			return
		}
		if e.Content == "" {
			return
		}
		var goal GoalEvent
		if err := json.Unmarshal([]byte(e.Content), &goal); err == nil && goal.Status != "" {
			e.Goal = &goal
			e.Content = ""
		}
	case TypeGoalClear:
		e.Goal = nil
		e.Content = ""
	}
}

// Delivers reports whether e shows the user something its thread's turn
// produced: a bot's chat message or a view Jaz accepted for presentation.
func (e Event) Delivers() bool {
	return e.RoomMessage != nil && e.RoomMessage.Speaker == "bot" || e.MCPApp != nil && e.MCPApp.Presented || e.Artifact != nil && e.Artifact.Presented
}

func (e Event) StorageContent() string {
	switch e.Type {
	case TypeVoiceMessage:
		return encodeContent(e.Content, e.Voice)
	case TypeAgentSession:
		return encodeContent(e.Content, e.AgentSession)
	case TypeAgentTask:
		return encodeContent(e.Content, e.AgentTask)
	case TypeArtifact:
		return encodeContent(e.Content, e.Artifact)
	case TypeLoopCreated:
		return encodeContent(e.Content, e.LoopCreated)
	case TypeBotActivity:
		return encodeContent(e.Content, e.BotActivity)
	case TypeRoomMessage:
		return encodeContent(e.Content, e.RoomMessage)
	case TypeMCPApp:
		return encodeContent(e.Content, e.MCPApp)
	case TypeProviderSubagent:
		return encodeContent(e.Content, e.ProviderSubagent)
	case TypeSideChatMessage:
		return encodeContent(e.Content, e.SideChat)
	case TypeGoalUpdate:
		return encodeContent(e.Content, e.Goal)
	case TypeGoalClear:
		return ""
	}
	return e.Content
}

func (e Event) SlimForStorage() Event {
	e.ACP = e.ACP.SlimForStorage()
	if e.Type != "acp" || e.ACP == nil {
		return e
	}
	acp := *e.ACP
	acp.Assistant = ""
	acp.Thought = ""
	acp.ToolCalls = nil
	acp.Permissions = nil
	e.ACP = &acp
	return e
}

func (e Event) NeedsStorageSlimming() bool {
	if e.ACP == nil {
		return false
	}
	acp := e.ACP
	if acp.Title != "" || acp.ModelProvider != "" || acp.Model != "" || acp.ReasoningEffort != "" || len(acp.Modes.AvailableModes) > 0 {
		return true
	}
	if len(acp.Plan) == 0 && (acp.Modes.CurrentModeID != "" || acp.Modes.PlanModeID != "") {
		return true
	}
	return e.Type == "acp" && (acp.Assistant != "" || acp.Thought != "" || len(acp.ToolCalls) > 0 || len(acp.Permissions) > 0)
}

type ACPEvent struct {
	Origin          string          `json:"origin,omitempty"`
	ID              string          `json:"id"`
	Slug            string          `json:"slug"`
	Title           string          `json:"title,omitempty"`
	ParentID        string          `json:"parent_id,omitempty"`
	Agent           string          `json:"agent"`
	SessionID       string          `json:"session_id"`
	ModelProvider   string          `json:"model_provider,omitempty"`
	Model           string          `json:"model,omitempty"`
	ReasoningEffort string          `json:"reasoning_effort,omitempty"`
	State           string          `json:"state"`
	StopReason      string          `json:"stop_reason,omitempty"`
	Assistant       string          `json:"assistant,omitempty"`
	Thought         string          `json:"thought,omitempty"`
	TextRunID       string          `json:"text_run_id,omitempty"`
	Error           string          `json:"error,omitempty"`
	Modes           ACPModeState    `json:"modes,omitzero"`
	Plan            []PlanEntry     `json:"plan,omitempty"`
	ToolCalls       []ACPToolCall   `json:"tool_calls,omitempty"`
	Permissions     []ACPPermission `json:"permissions,omitempty"`
	GoalRequested   bool            `json:"goal_requested"`
	SuggestedPrompt string          `json:"suggested_prompt,omitempty"`
	LastEventAt     time.Time       `json:"last_event_at,omitzero"`
	LastToolAt      time.Time       `json:"last_tool_at,omitzero"`
	// TurnStartedAt names the turn a turn_finished event ends.
	TurnStartedAt time.Time `json:"turn_started_at,omitzero"`
}

// PlanCleared is the explicit-empty plan. A nil plan makes no statement (the
// marshaler omits the field); PlanCleared serializes as plan:[] so subscribers
// see that a previously published plan no longer stands.
var PlanCleared = []PlanEntry{}

func (e ACPEvent) MarshalJSON() ([]byte, error) {
	type acpEvent ACPEvent
	if e.Plan != nil {
		return json.Marshal(struct {
			acpEvent
			Plan []PlanEntry `json:"plan"`
		}{
			acpEvent: acpEvent(e),
			Plan:     e.Plan,
		})
	}
	return json.Marshal(struct {
		acpEvent
		Plan []PlanEntry `json:"plan,omitempty"`
	}{
		acpEvent: acpEvent(e),
	})
}

// SlimForStorage returns a copy without session-constant fields: repeating
// titles, model metadata, and the mode catalog on every stored row dominated
// transcript payloads (~70-90% of bytes on tool-heavy threads). The slug stays
// embedded as a durable label fallback, and task-bearing events keep the
// current/plan mode ids that approval state reads. Migration 0014 applies the
// same rule to historical rows.
func (e *ACPEvent) SlimForStorage() *ACPEvent {
	if e == nil {
		return nil
	}
	slim := *e
	slim.Title = ""
	slim.ModelProvider = ""
	slim.Model = ""
	slim.ReasoningEffort = ""
	slim.Modes.AvailableModes = nil
	if len(slim.Plan) == 0 {
		slim.Modes = ACPModeState{}
	}
	return &slim
}

type PlanEvent struct {
	Explanation      string      `json:"explanation,omitempty"`
	Plan             []PlanEntry `json:"plan,omitempty"`
	AwaitingApproval bool        `json:"awaiting_approval,omitempty"`
}

const (
	GoalStatusRequested     = goal.StatusRequested
	GoalStatusActive        = goal.StatusActive
	GoalStatusPaused        = goal.StatusPaused
	GoalStatusBlocked       = goal.StatusBlocked
	GoalStatusUsageLimited  = goal.StatusUsageLimited
	GoalStatusBudgetLimited = goal.StatusBudgetLimited
	GoalStatusComplete      = goal.StatusComplete
)

type GoalEvent = goal.State

type ACPModeState struct {
	CurrentModeID  string    `json:"current_mode_id,omitempty"`
	PlanModeID     string    `json:"plan_mode_id,omitempty"`
	AvailableModes []ACPMode `json:"available_modes,omitempty"`
}

type ACPMode struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
}

type PlanEntry struct {
	Content  string `json:"content"`
	Status   string `json:"status,omitempty"`
	Priority string `json:"priority,omitempty"`
}

type ACPPlanEntry = PlanEntry

type ACPToolCall struct {
	ID        string            `json:"id"`
	Title     string            `json:"title,omitempty"`
	Status    string            `json:"status,omitempty"`
	Kind      string            `json:"kind,omitempty"`
	ToolName  string            `json:"tool_name,omitempty"`
	Content   []ACPToolContent  `json:"content,omitempty"`
	Locations []ACPToolLocation `json:"locations,omitempty"`
	RawInput  map[string]any    `json:"raw_input,omitempty"`
	RawOutput json.RawMessage   `json:"raw_output,omitempty"`
	Runtime   ACPToolRuntime    `json:"runtime,omitzero"`
	StartedAt time.Time         `json:"started_at,omitzero"`
	UpdatedAt time.Time         `json:"updated_at,omitzero"`
}

type ACPToolLocation struct {
	Path string `json:"path"`
	Line int    `json:"line,omitempty"`
}

// ACPToolContent is a normalized tool-call result block, distilled from the ACP
// ToolCallContent union so every agent (claude/codex/opencode/native) renders
// through one shape. Type is "text", "link", or "diff".
type ACPToolContent struct {
	Type    string `json:"type"`
	Text    string `json:"text,omitempty"`
	URI     string `json:"uri,omitempty"`
	Title   string `json:"title,omitempty"`
	Path    string `json:"path,omitempty"`
	OldText string `json:"old_text,omitempty"`
	NewText string `json:"new_text,omitempty"`
}

type ACPToolRuntime struct {
	TerminalID         string  `json:"terminal_id,omitempty"`
	TerminalCwd        string  `json:"terminal_cwd,omitempty"`
	ElapsedTimeSeconds float64 `json:"elapsed_time_seconds,omitempty"`
	TerminalOutput     string  `json:"terminal_output,omitempty"`
	TerminalExitCode   *int    `json:"terminal_exit_code,omitempty"`
	TerminalExitSignal *string `json:"terminal_exit_signal,omitempty"`
}

func (r ACPToolRuntime) IsZero() bool {
	return r.TerminalID == "" &&
		r.TerminalCwd == "" &&
		r.ElapsedTimeSeconds == 0 &&
		r.TerminalOutput == "" &&
		r.TerminalExitCode == nil &&
		r.TerminalExitSignal == nil
}

type ACPPermission struct {
	Origin           string                  `json:"origin,omitempty"`
	AfterMessageSeq  *int64                  `json:"after_message_seq,omitempty"`
	TurnStartedAt    time.Time               `json:"turn_started_at,omitzero"`
	ID               string                  `json:"id"`
	SessionID        string                  `json:"session_id,omitempty"`
	Title            string                  `json:"title,omitempty"`
	ToolCallID       string                  `json:"tool_call_id,omitempty"`
	Content          string                  `json:"content,omitempty"`
	Options          []ACPPermissionOption   `json:"options,omitempty"`
	Locations        []ACPPermissionLocation `json:"locations,omitempty"`
	Questions        []ACPQuestion           `json:"questions,omitempty"`
	Answers          map[string][]string     `json:"answers,omitempty"`
	VaultApproval    *VaultApprovalSpec      `json:"vault_approval,omitempty"`
	VaultRequest     *VaultRequestSpec       `json:"vault_request,omitempty"`
	Status           string                  `json:"status,omitempty"`
	SelectedOptionID string                  `json:"selected_option_id,omitempty"`
}

// VaultApprovalSpec carries non-secret confirmation details for a payment card autofill.
type VaultApprovalSpec struct {
	ItemID          string `json:"item_id"`
	Kind            string `json:"kind"`
	Label           string `json:"label"`
	CardBrand       string `json:"card_brand,omitempty"`
	CardLast4       string `json:"card_last4,omitempty"`
	CardExpMonth    int    `json:"card_exp_month,omitempty"`
	CardExpYear     int    `json:"card_exp_year,omitempty"`
	MerchantOrigin  string `json:"merchant_origin"`
	CheckoutSummary string `json:"checkout_summary,omitempty"`
}

// VaultRequestSpec prompts the user with an inline Secure Form card that writes
// directly to the Vault API without placing secrets in chat history.
type VaultRequestSpec struct {
	Kind   string `json:"kind"`
	Domain string `json:"domain,omitempty"`
	Label  string `json:"label,omitempty"`
	Reason string `json:"reason,omitempty"`
}

type ACPQuestion struct {
	ID          string              `json:"id"`
	Header      string              `json:"header,omitempty"`
	Question    string              `json:"question"`
	IsOther     bool                `json:"is_other,omitempty"`
	IsSecret    bool                `json:"is_secret,omitempty"`
	MultiSelect bool                `json:"multi_select,omitempty"`
	Options     []ACPQuestionOption `json:"options,omitempty"`
}

type ACPQuestionOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type ACPPermissionOption struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind,omitempty"`
}

type ACPPermissionLocation struct {
	Path string `json:"path"`
	Line int    `json:"line,omitempty"`
}

type Bus struct {
	mu   sync.Mutex
	subs map[string]map[chan Event][]string
}

const subscriberBuffer = 64

func New() *Bus {
	return &Bus{subs: map[string]map[chan Event][]string{}}
}

// An empty sessionID watches all threads. Types, when supplied, filter before
// buffering so high-volume transcript traffic cannot displace state changes.
func (b *Bus) Subscribe(ctx context.Context, sessionID string, types ...string) <-chan Event {
	ch := make(chan Event, subscriberBuffer)
	b.mu.Lock()
	if b.subs[sessionID] == nil {
		b.subs[sessionID] = map[chan Event][]string{}
	}
	b.subs[sessionID][ch] = types
	b.mu.Unlock()
	go func() {
		<-ctx.Done()
		b.mu.Lock()
		if subs := b.subs[sessionID]; subs != nil {
			if _, ok := subs[ch]; ok {
				delete(subs, ch)
				close(ch)
			}
			if len(subs) == 0 {
				delete(b.subs, sessionID)
			}
		}
		b.mu.Unlock()
	}()
	return ch
}

func (b *Bus) Publish(event Event) {
	if event.At.IsZero() {
		event.At = time.Now().UTC()
	}
	b.mu.Lock()
	for _, id := range []string{event.SessionID, ""} {
		subs := b.subs[id]
		for ch, types := range subs {
			if len(types) > 0 && !slices.Contains(types, event.Type) {
				continue
			}
			select {
			case ch <- event:
			default:
				delete(subs, ch)
				close(ch)
			}
		}
		if len(subs) == 0 {
			delete(b.subs, id)
		}
	}
	b.mu.Unlock()
}

func decodeContent[T any](e *Event, target **T) {
	if *target == nil && e.Content != "" {
		var payload T
		if json.Unmarshal([]byte(e.Content), &payload) != nil {
			return
		}
		*target = &payload
	}
	if *target != nil {
		e.Content = ""
	}
}

func encodeContent[T any](content string, payload *T) string {
	if payload == nil {
		return content
	}
	if data, err := json.Marshal(payload); err == nil {
		return string(data)
	}
	return content
}
