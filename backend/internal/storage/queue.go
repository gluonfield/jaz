package storage

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/turnengine"
)

type QueuedMessage struct {
	// A rejected prompt stays in the outbox until an explicit retry or discard.
	StartError string `json:"start_error,omitempty"`
	// A submitted send waits for dispatch, outside the editable user queue.
	Submitted       bool              `json:"submitted,omitempty"`
	Record          *Message          `json:"-"`
	ClientRequestID string            `json:"client_request_id,omitempty"`
	ID              string            `json:"id,omitempty"`
	Text            string            `json:"text"`
	Kind            QueuedMessageKind `json:"kind,omitempty"`
	Action          QueuedAction      `json:"action,omitempty"`
	Contexts        []MessageContext  `json:"contexts,omitempty"`
	Quotes          []string          `json:"quotes,omitempty"`
	AttachmentIDs   []string          `json:"attachment_ids,omitempty"`
	PlanRequested   bool              `json:"plan_requested,omitempty"`
	GoalRequested   bool              `json:"goal_requested,omitempty"`
	Output          *TurnOutput       `json:"output,omitempty"`
	// From is the thread whose agent sent the message, or whose result an
	// internal message reports.
	From string `json:"from,omitempty"`
	// ParentOutput is what the sender's turn was answering when it sent the
	// message; the result of the turn the message begins goes on to answer it.
	ParentOutput *TurnOutput `json:"parent_output,omitempty"`
	// SentAt is when the user queued the message; Jaz's own have none.
	SentAt time.Time `json:"sent_at,omitzero"`
}

func (message *QueuedMessage) Submit(attachments []Attachment) {
	message.Submitted = true
	record := UserMessageRecord(message.Text, message.Contexts, attachments)
	record.FromUser = true
	record.CreatedAt = message.SentAt
	record.Blocks = AppendClientRequest(record.Blocks, message.ClientRequestID)
	message.Record = &record
}

// SentByAgent reports a prompt an agent sent, which reports its result back
// to the thread's parent.
func (message QueuedMessage) SentByAgent() bool {
	return message.From != "" && !message.IsInternal()
}

// Turn is the turn the message begins once claimed, before its agent has it.
func (message QueuedMessage) Turn(at time.Time) *Turn {
	sent := message.SentByAgent()
	return &Turn{
		ID: message.ID, StartedAt: at, PendingMessage: &message, ParentOutput: message.ParentOutput,
		ParentVisible: sent, NotifyParent: sent && !message.PlanRequested,
	}
}

type QueuedMessageKind string

const (
	QueuedMessageKindPublic    QueuedMessageKind = ""
	QueuedMessageKindInternal  QueuedMessageKind = "internal"
	QueuedMessageKindTaskWake  QueuedMessageKind = "task_wake"
	QueuedMessageKindSwarmWake QueuedMessageKind = "swarm_wake"
)

type QueuedAction string

const (
	QueuedActionArchive             QueuedAction = "archive"
	QueuedActionUnarchive           QueuedAction = "unarchive"
	QueuedActionCompact             QueuedAction = "compact"
	QueuedActionRepoCommit          QueuedAction = "repo/commit"
	QueuedActionRepoPush            QueuedAction = "repo/push"
	QueuedActionRepoMerge           QueuedAction = "repo/merge"
	QueuedActionRepoMergeFromMain   QueuedAction = "repo/merge-from-main"
	QueuedActionRepoRestoreWorktree QueuedAction = "repo/restore-worktree"
)

func NormalizeQueuedMessages(messages []QueuedMessage) []QueuedMessage {
	if len(messages) == 0 {
		return nil
	}
	out := make([]QueuedMessage, 0, len(messages))
	for _, message := range messages {
		normalized, ok := NormalizeQueuedMessage(message)
		if !ok {
			continue
		}
		out = append(out, normalized)
	}
	return out
}

func CanonicalQueuedMessages(messages []QueuedMessage) []QueuedMessage {
	messages = NormalizeQueuedMessages(messages)
	if len(messages) == 0 {
		return nil
	}
	out := append([]QueuedMessage(nil), messages...)
	seen := make(map[string]bool, len(out))
	for i := range out {
		id := strings.TrimSpace(out[i].ID)
		if id == "" || seen[id] {
			id = legacyQueuedMessageID(i, seen)
		}
		out[i].ID = id
		seen[id] = true
	}
	return out
}

func CanonicalSessionQueue(session Session) Session {
	session.QueuedMessages = CanonicalQueuedMessages(session.QueuedMessages)
	if session.PendingSteer != nil {
		pending := CanonicalQueuedMessages([]QueuedMessage{*session.PendingSteer})
		if len(pending) > 0 {
			session.PendingSteer = &pending[0]
		} else {
			session.PendingSteer = nil
		}
	}
	return session
}

func legacyQueuedMessageID(index int, seen map[string]bool) string {
	id := fmt.Sprintf("legacy-%d", index)
	for n := 2; seen[id]; n++ {
		id = fmt.Sprintf("legacy-%d-%d", index, n)
	}
	return id
}

func NormalizeQueuedMessage(message QueuedMessage) (QueuedMessage, bool) {
	message.ID = strings.TrimSpace(message.ID)
	message.Action = normalizeQueuedAction(message.Action)
	message.Text = strings.TrimSpace(message.Text)
	if message.Action != "" {
		message.Output = nil
		message.Kind = QueuedMessageKindPublic
		message.Contexts = nil
		message.Quotes = nil
		message.AttachmentIDs = nil
		message.PlanRequested = false
		message.GoalRequested = false
		return message, true
	}
	message.Kind = normalizeQueuedMessageKind(message.Kind)
	if !message.IsInternal() {
		message.Output = nil
	}
	message.Contexts = NormalizeMessageContexts(append(SelectionContexts(message.Quotes), message.Contexts...))
	message.Quotes = nil
	message.AttachmentIDs = protocol.NormalizeAttachmentIDs(message.AttachmentIDs)
	return message, message.Text != "" || len(message.Contexts) > 0 || len(message.AttachmentIDs) > 0
}

func NewQueuedMessage(text string, attachmentIDs []string) QueuedMessage {
	return QueuedMessage{Text: strings.TrimSpace(text), AttachmentIDs: protocol.NormalizeAttachmentIDs(attachmentIDs)}
}

func NewInternalQueuedMessage(text string) QueuedMessage {
	return NewQueuedMessage(text, nil).AsInternal()
}

func NewTaskWake(text string) QueuedMessage {
	return QueuedMessage{Kind: QueuedMessageKindTaskWake, Text: text}
}

// SplitQueuedMessages keeps scheduler work and undelivered sends
// outside the queue that users can see and edit.
func SplitQueuedMessages(messages []QueuedMessage) (hidden, public []QueuedMessage) {
	for _, message := range CanonicalQueuedMessages(messages) {
		if message.IsInternal() || message.Submitted || message.InOutbox() {
			hidden = append(hidden, message)
		} else {
			public = append(public, message)
		}
	}
	return hidden, public
}

func (message QueuedMessage) InOutbox() bool {
	return message.StartError != ""
}

func (message QueuedMessage) IsInternal() bool {
	return normalizeQueuedMessageKind(message.Kind) != QueuedMessageKindPublic
}

func (message QueuedMessage) IsAction() bool {
	return message.Action != ""
}

func (message QueuedMessage) AsInternal() QueuedMessage {
	message.Action = ""
	if !message.IsInternal() {
		message.Kind = QueuedMessageKindInternal
	}
	return message
}

func (message QueuedMessage) AsPublic() QueuedMessage {
	message.Kind = QueuedMessageKindPublic
	return message
}

func normalizeQueuedMessageKind(kind QueuedMessageKind) QueuedMessageKind {
	switch kind {
	case QueuedMessageKindInternal, QueuedMessageKindTaskWake, QueuedMessageKindSwarmWake:
		return kind
	default:
		return QueuedMessageKindPublic
	}
}

func normalizeQueuedAction(action QueuedAction) QueuedAction {
	switch action {
	case QueuedActionArchive,
		QueuedActionUnarchive,
		QueuedActionCompact,
		QueuedActionRepoCommit,
		QueuedActionRepoPush,
		QueuedActionRepoMerge,
		QueuedActionRepoMergeFromMain,
		QueuedActionRepoRestoreWorktree:
		return action
	default:
		return ""
	}
}

func ValidQueuedAction(action QueuedAction) bool {
	return normalizeQueuedAction(action) != ""
}

func MarshalQueuedMessages(messages []QueuedMessage) (string, error) {
	messages = NormalizeQueuedMessages(messages)
	if len(messages) == 0 {
		return "[]", nil
	}
	data, err := json.Marshal(messages)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func MarshalQueuedMessage(message *QueuedMessage) (string, error) {
	if message == nil {
		return "", nil
	}
	normalized, ok := NormalizeQueuedMessage(*message)
	if !ok {
		return "", nil
	}
	data, err := json.Marshal(normalized)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func NextQueuedPrompt(prompts []QueuedMessage) (QueuedMessage, bool) {
	return turnengine.Next(prompts, func(prompt QueuedMessage) turnengine.Lane {
		switch {
		case prompt.StartError != "":
			return turnengine.Blocked
		case prompt.Submitted:
			return turnengine.Submitted
		case prompt.IsInternal():
			return turnengine.Background
		default:
			return turnengine.Queued
		}
	})
}

func ClaimQueuedMessage(queue []QueuedMessage, selected QueuedMessage) (QueuedMessage, []QueuedMessage, error) {
	next, ready := NextQueuedPrompt(queue)
	state := turnengine.State{Waiting: ready}
	if state.Decide(turnengine.Command{Mode: turnengine.RecoverMode}) != turnengine.PromoteNext || next.ID != selected.ID {
		return QueuedMessage{}, nil, ErrQueueChanged
	}
	return TakeQueuedMessage(queue, selected)
}

func TakeQueuedMessage(queue []QueuedMessage, selected QueuedMessage) (QueuedMessage, []QueuedMessage, error) {
	wanted, err := MarshalQueuedMessage(&selected)
	if err != nil {
		return QueuedMessage{}, nil, err
	}
	for i, message := range queue {
		if selected.ID == "" || message.ID != selected.ID {
			continue
		}
		actual, err := MarshalQueuedMessage(&message)
		if err != nil {
			return QueuedMessage{}, nil, err
		}
		if actual != wanted {
			break
		}
		return message, append(queue[:i:i], queue[i+1:]...), nil
	}
	return QueuedMessage{}, nil, ErrQueueChanged
}

func UnmarshalQueuedMessages(raw string) ([]QueuedMessage, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var entries []json.RawMessage
	if err := json.Unmarshal([]byte(raw), &entries); err != nil {
		return nil, fmt.Errorf("queued messages: %w", err)
	}
	messages := make([]QueuedMessage, 0, len(entries))
	for _, entry := range entries {
		var message QueuedMessage
		if err := json.Unmarshal(entry, &message); err == nil {
			messages = append(messages, message)
			continue
		}
		var text string
		if err := json.Unmarshal(entry, &text); err != nil {
			return nil, fmt.Errorf("queued messages: %w", err)
		}
		messages = append(messages, NewQueuedMessage(text, nil))
	}
	return CanonicalQueuedMessages(messages), nil
}

func UnmarshalQueuedMessage(raw string) (*QueuedMessage, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "null" {
		return nil, nil
	}
	var message QueuedMessage
	if err := json.Unmarshal([]byte(raw), &message); err == nil {
		normalized, ok := NormalizeQueuedMessage(message)
		if !ok {
			return nil, nil
		}
		canonical := CanonicalQueuedMessages([]QueuedMessage{normalized})
		return &canonical[0], nil
	}
	var text string
	if err := json.Unmarshal([]byte(raw), &text); err != nil {
		return nil, fmt.Errorf("queued message: %w", err)
	}
	normalized, ok := NormalizeQueuedMessage(NewQueuedMessage(text, nil))
	if !ok {
		return nil, nil
	}
	canonical := CanonicalQueuedMessages([]QueuedMessage{normalized})
	return &canonical[0], nil
}

var ErrQueueItemMissing = errors.New("queued prompt changed; refresh and try again")

func queueIDs(items []QueuedMessage) []string {
	ids := make([]string, len(items))
	for i, m := range items {
		ids[i] = m.ID
	}
	return ids
}

func (update QueueUpdate) Apply(session Session) ([]QueuedMessage, error) {
	before, err := MarshalQueuedMessages(update.Before)
	if err != nil {
		return nil, err
	}
	actual, err := MarshalQueuedMessages(session.QueuedMessages)
	if err != nil {
		return nil, err
	}
	if actual != before {
		return nil, ErrQueueChanged
	}
	if update.Mutation != nil {
		return mutateQueue(session.QueuedMessages, *update.Mutation)
	}
	if update.Input != nil {
		switch session.DecideTurn(*update.Input) {
		case turnengine.Start, turnengine.Submit, turnengine.Enqueue:
		default:
			return nil, ErrQueueChanged
		}
	}
	return update.After, nil
}

func mutateQueue(current []QueuedMessage, req protocol.QueueMutation) ([]QueuedMessage, error) {
	hidden, items := SplitQueuedMessages(current)
	state := turnengine.State{Queue: queueIDs(items)}
	cmd := turnengine.Command{Mode: turnengine.QueueModeFor(req.Op), ID: req.ID, IDs: req.IDs}
	switch state.Decide(cmd) {
	case turnengine.Edit:
		i := slices.Index(state.Queue, cmd.ID)
		items[i].Text = req.Message.Text
	case turnengine.Delete:
		i := slices.Index(state.Queue, cmd.ID)
		items = slices.Delete(items, i, i+1)
	case turnengine.ReorderQueue:
		items, _ = turnengine.Reorder(items, cmd.IDs, func(m QueuedMessage) string { return m.ID })
	case turnengine.Missing:
		return nil, ErrQueueItemMissing
	default:
		return nil, ErrQueueChanged
	}
	return append(hidden, items...), nil
}
