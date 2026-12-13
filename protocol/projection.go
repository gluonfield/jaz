package protocol

import (
	"cmp"
	"fmt"
	"maps"
	"net/url"
	"sort"
	"strconv"
	"strings"
)

type ProjectionOp string

const (
	ProjectionAppend  ProjectionOp = "append"
	ProjectionReplace ProjectionOp = "replace"
)

type projectedItem struct {
	event  Event
	chunks []string
}

type eventSequence struct {
	sessionID string
	seq       int64
}

// Projector consumes one thread's events in journal order.
type Projector struct {
	items     []projectedItem
	byKey     map[string]int
	seen      map[eventSequence]struct{}
	annotator Annotator
}

type Annotator struct {
	open      Event
	providers map[string]Event
	index     int
}

func (a Annotator) Clone() Annotator {
	a.providers = maps.Clone(a.providers)
	return a
}

func NewProjector() *Projector {
	return &Projector{byKey: map[string]int{}, seen: map[eventSequence]struct{}{}}
}

func (p *Projector) Apply(event Event) (Event, bool) {
	if event.Seq != 0 {
		sequence := eventSequence{event.SessionID, event.Seq}
		if _, seen := p.seen[sequence]; seen {
			return Event{}, false
		}
		p.seen[sequence] = struct{}{}
	}
	event = p.annotator.Annotate(event)
	key := event.ProjectionKey
	index, exists := p.byKey[key]
	if !exists {
		index = len(p.items)
		p.items = append(p.items, projectedItem{})
		if key != "" {
			p.byKey[key] = index
		}
	}
	item := &p.items[index]
	text := isACPTextEvent(event)
	if event.ProjectionOp != ProjectionAppend || !text {
		item.chunks = nil
	}
	if text {
		item.chunks = append(item.chunks, acpTextChunk(event))
	}
	previous := item.event
	item.event = event
	if exists && text && event.ProjectionOp == ProjectionAppend {
		item.event.ACP = mergeAppendedACP(previous.ACP, event.ACP)
	}
	if exists && event.Type == TypeACPMessage {
		// A correction edits the displayed item in place. Seq still advances the replay cursor.
		item.event.FirstSeq = cmp.Or(previous.FirstSeq, event.FirstSeq)
		if event.ProjectionOp == ProjectionReplace {
			item.event.FirstSeq = cmp.Or(item.event.FirstSeq, previous.Seq)
		}
		if item.event.FirstSeq != 0 {
			item.event.At = previous.At
		}
	}
	return event, true
}

func (a *Annotator) Annotate(event Event) Event {
	index := a.index
	a.index++
	if isACPTextEvent(event) {
		if event.ProjectionKey == "" {
			if a.open.ProjectionKey != "" && canMergeACPTextEvent(a.open, event) {
				event.ProjectionKey = a.open.ProjectionKey
			} else {
				event.ProjectionKey = textProjectionKey(event, index)
			}
		}
		if event.ProjectionKey != "" && event.ProjectionOp == "" {
			event.ProjectionOp = ProjectionAppend
		}
		a.open = event
		return event
	}
	event = EnsureStatelessProjection(event)
	if event.Type == TypeProviderSubagent && event.ProjectionKey != "" {
		if a.providers == nil {
			a.providers = make(map[string]Event)
		}
		if previous, ok := a.providers[event.ProjectionKey]; ok {
			if previous.ProviderSubagent != nil && event.ProviderSubagent != nil {
				subagent := MergeProviderSubagentEvent(*previous.ProviderSubagent, *event.ProviderSubagent)
				event.ProviderSubagent = &subagent
				event.Content = ""
			}
			event.ProjectionKey = previous.ProjectionKey
			event.ProjectionOp = ProjectionReplace
		}
		if providerSubagentProjectionOpen(event.ProviderSubagent) {
			a.providers[event.ProjectionKey] = event
		} else {
			delete(a.providers, event.ProjectionKey)
		}
	}
	if a.open.ProjectionKey != "" && !keepsACPTextStreamOpen(a.open, event) {
		a.open = Event{}
	}
	return event
}

func providerSubagentProjectionOpen(subagent *ProviderSubagentEvent) bool {
	return subagent != nil && !subagent.Status.Ended()
}

func EnsureStatelessProjection(event Event) Event {
	if event.ProjectionKey != "" {
		if event.ProjectionOp == "" {
			event.ProjectionOp = ProjectionReplace
			if isACPTextEvent(event) {
				event.ProjectionOp = ProjectionAppend
			}
		}
		return event
	}
	if isACPTextEvent(event) {
		return event
	}
	if key := projectionCoalesceKey(event); key != "" {
		event.ProjectionKey = key
		event.ProjectionOp = ProjectionReplace
	}
	return event
}

func NeedsProjection(event Event) bool {
	return event.ProjectionKey == "" && (isProjectableACPTextEvent(event) || projectionCoalesceKey(event) != "")
}

func (p *Projector) Events() []Event {
	items := make([]transcriptItem, 0, len(p.items))
	for index, item := range p.items {
		event := item.event
		if len(item.chunks) > 1 {
			setACPText(&event, strings.Join(item.chunks, ""))
		}
		items = append(items, transcriptItem{event: event, index: index})
	}
	sort.SliceStable(items, func(i, j int) bool {
		return transcriptItemLess(items[i], items[j])
	})
	out := make([]Event, 0, len(items))
	for _, item := range items {
		out = append(out, item.event)
	}
	return out
}

// A provider can correct an item after a tool call or another agent's output.
func (event Event) TextRunKey(turnID string) string {
	return strings.Join([]string{
		event.Type, url.QueryEscape(event.SessionID), url.QueryEscape(turnID),
		url.QueryEscape(event.ACP.ID), url.QueryEscape(event.ACP.Agent), url.QueryEscape(event.ACP.TextRunID),
	}, ":")
}

func textProjectionKey(event Event, sourceIndex int) string {
	if event.ACP == nil || event.ACP.TextRunID == "" {
		return ""
	}
	seq := cmp.Or(event.SourceSeq, event.Seq)
	start := strconv.FormatInt(seq, 10)
	if seq == 0 {
		start = strconv.FormatInt(eventUnixNano(event.At), 10) + ":" + strconv.Itoa(sourceIndex+1)
	}
	return "acp_text:" + event.SessionID + ":" + event.ACP.ID + ":" + event.Type + ":" + event.ACP.TextRunID + ":" + start
}

func MergeProviderSubagentEvent(prev, next ProviderSubagentEvent) ProviderSubagentEvent {
	if next.Provider == "" {
		next.Provider = prev.Provider
	}
	if next.ThreadID == "" {
		next.ThreadID = prev.ThreadID
	}
	if next.ParentID == "" {
		next.ParentID = prev.ParentID
	}
	if next.Name == "" {
		next.Name = prev.Name
	}
	if next.Task == "" {
		next.Task = prev.Task
	}
	if next.Role == "" {
		next.Role = prev.Role
	}
	if next.Status == "" {
		next.Status = prev.Status
	}
	if next.Summary == "" {
		next.Summary = prev.Summary
	}
	if next.Prompt == "" {
		next.Prompt = prev.Prompt
	}
	if next.Model == "" {
		next.Model = prev.Model
	}
	if next.ReasoningEffort == "" {
		next.ReasoningEffort = prev.ReasoningEffort
	}
	if next.StartedAtMs == 0 {
		next.StartedAtMs = prev.StartedAtMs
	}
	if next.CompletedAtMs == 0 {
		next.CompletedAtMs = prev.CompletedAtMs
	}
	return next
}

func CompleteProviderSubagentSnapshot(previous, next Event) Event {
	if previous.Type != TypeProviderSubagent || next.Type != TypeProviderSubagent ||
		previous.ProviderSubagent == nil || next.ProviderSubagent == nil ||
		previous.ProjectionKey == "" || previous.ProjectionKey != next.ProjectionKey {
		return next
	}
	subagent := MergeProviderSubagentEvent(*previous.ProviderSubagent, *next.ProviderSubagent)
	next.ProviderSubagent = &subagent
	next.Content = ""
	return next
}

func NeedsProviderSubagentSnapshot(event Event) bool {
	return ownerScopedProviderSubagentProjection(event)
}

func LatestACPTurn(events []Event, sessionID string) []Event {
	start := 0
	terminals := 0

scan:
	for i := len(events) - 1; i >= 0; i-- {
		event := events[i]
		if event.Type != "acp" || event.ACP == nil || event.ACP.ID != sessionID {
			continue
		}
		switch event.ACP.State {
		case "idle", "failed", "cancelled":
			terminals++
			if terminals == 2 {
				start = i + 1
				break scan
			}
		}
	}
	return CompactTranscript(events[start:])
}

func projectionCoalesceKey(event Event) string {
	if event.ACP != nil && event.ACP.Origin != "" {
		return ""
	}
	if event.Type == "plan_update" && event.Plan != nil {
		return "plan_update:" + event.SessionID
	}
	if event.Type == "proposed_plan" && event.Plan != nil {
		id := event.SessionID
		if event.ACP != nil && event.ACP.ID != "" {
			id = event.ACP.ID
		}
		return "proposed_plan:" + id
	}
	if event.Type == TypeGoalUpdate && event.Goal != nil {
		return "goal_update:" + event.SessionID
	}
	if event.Type == TypeGoalClear {
		return "goal_update:" + event.SessionID
	}
	if event.ACP != nil && event.ACP.ID != "" && event.ACP.Plan != nil {
		return "acp_plan:" + event.ACP.ID
	}
	if event.Type == "acp" && event.ACP != nil && event.ACP.ID != "" {
		if event.ACP.ParentID == event.SessionID && event.ACP.ID != event.SessionID {
			return "acp_status:" + event.ACP.ID
		}
		if len(event.ACP.ToolCalls) > 0 {
			return "acp_tools:" + event.ACP.ID
		}
		if event.ACP.Error != "" {
			return "acp_error:" + event.ACP.ID
		}
		return "acp_status:" + event.ACP.ID
	}
	if event.Type == "acp_tool" && event.ACP != nil && event.ACP.ID != "" && len(event.ACP.ToolCalls) > 0 && event.ACP.ToolCalls[0].ID != "" {
		return "acp_tool:" + event.ACP.ID + ":" + event.ACP.ToolCalls[0].ID
	}
	if event.Type == TypeProviderSubagent && event.ProviderSubagent != nil && event.ProviderSubagent.ID != "" {
		return ProviderSubagentProjectionKey("", *event.ProviderSubagent)
	}
	if event.Type == TypeVoiceMessage && event.Voice != nil && event.Voice.CallID != "" && event.Voice.ID != "" {
		return "voice:" + event.SessionID + ":" + event.Voice.CallID + ":" + event.Voice.ID
	}
	if event.Type == TypeLoopCreated && event.LoopCreated != nil && event.LoopCreated.LoopID != "" {
		return "loop_created:" + event.LoopCreated.LoopID
	}
	return ""
}

func ProviderSubagentProjectionKey(ownerID string, subagent ProviderSubagentEvent) string {
	if subagent.ID == "" {
		return ""
	}
	key := "provider_subagent:"
	if ownerID != "" {
		key += ownerID + ":"
	}
	return key + subagent.Provider + ":" + subagent.ID
}

func StorageCoalesceKey(event Event) string {
	if event.ACP != nil && event.ACP.Origin != "" {
		return ""
	}
	if NeedsProviderSubagentSnapshot(event) {
		return event.ProjectionKey
	}
	if event.Type == TypeAgentSession {
		return TypeAgentSession
	}
	// A presentation that replaces an earlier one leaves a single stored event.
	if event.Type == TypeArtifact {
		return event.ProjectionKey
	}
	if event.Type == TypeVoiceMessage {
		return EnsureStatelessProjection(event).ProjectionKey
	}
	if event.Type == "acp_tool" {
		return projectionCoalesceKey(event)
	}
	if event.Type == "acp" && event.ACP != nil && event.ACP.ID != "" && acpStatusKeepsTextStreamOpen(event.ACP) {
		return "acp_status:" + event.ACP.ID
	}
	// A bot's identity file changed at one time once, however many turns
	// ending together observe it.
	if event.Type == TypeBotActivity && event.BotActivity != nil && event.BotActivity.Kind == "file_changed" {
		return fmt.Sprintf("bot_file:%s:%d", event.BotActivity.Label, event.At.UnixMilli())
	}
	return ""
}

func ownerScopedProviderSubagentProjection(event Event) bool {
	return event.Type == TypeProviderSubagent &&
		event.ProviderSubagent != nil &&
		event.ProjectionKey != "" &&
		event.ProjectionKey != ProviderSubagentProjectionKey("", *event.ProviderSubagent)
}
