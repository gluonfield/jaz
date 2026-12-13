package protocol

import (
	"cmp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

type transcriptItem struct {
	event Event
	index int
}

type TextChunkCompaction struct {
	Event      Event
	DeleteSeqs []int64
}

func SplitTextEvent(event Event, maxBytes int) []Event {
	if maxBytes <= 0 || !isACPTextEvent(event) {
		return []Event{event}
	}
	text := acpTextChunk(event)
	if len(text) <= maxBytes {
		return []Event{event}
	}
	parts := make([]Event, 0, len(text)/maxBytes+1)
	for len(text) > 0 {
		end := min(maxBytes, len(text))
		for end < len(text) && end > 0 && !utf8.RuneStart(text[end]) {
			end--
		}
		if end == 0 {
			_, end = utf8.DecodeRuneInString(text)
		}
		part := event
		if len(parts) > 0 && part.ProjectionOp == ProjectionReplace {
			part.ProjectionOp = ProjectionAppend
		}
		part.Seq = 0
		setACPText(&part, text[:end])
		parts = append(parts, part)
		text = text[end:]
	}
	return parts
}

func SplitTextEvents(events []Event, maxBytes int) ([]Event, []int) {
	expanded := make([]Event, 0, len(events))
	last := make([]int, len(events))
	for i, event := range events {
		expanded = append(expanded, SplitTextEvent(event, maxBytes)...)
		last[i] = len(expanded) - 1
	}
	return expanded, last
}

func CompactTranscript(events []Event) []Event {
	if len(events) == 0 {
		return nil
	}
	projector := NewProjector()
	for _, event := range dedupeBySeq(events) {
		projector.Apply(event)
	}
	return projector.Events()
}

func CompactTextChunks(events []Event) []Event {
	if len(events) == 0 {
		return nil
	}
	items := compactACPTextRuns(events, 0)
	out := make([]Event, 0, len(items))
	for _, item := range items {
		out = append(out, item.event)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return transcriptItemLess(
			transcriptItem{event: out[i], index: i},
			transcriptItem{event: out[j], index: j},
		)
	})
	return out
}

func CompactTextSegments(events []Event, maxBytes int) []TextChunkCompaction {
	var segments []TextChunkCompaction
	for _, item := range compactACPTextRuns(events, maxBytes) {
		if len(item.chunks) > 0 {
			segments = append(segments, TextChunkCompaction{Event: item.event, DeleteSeqs: item.deleteSeqs})
		}
	}
	return segments
}

func NeedsStorageCompaction(event Event) bool {
	return isProjectableACPTextEvent(event)
}

type compactedTextItem struct {
	event      Event
	chunks     []string
	deleteSeqs []int64
}

func compactACPTextRuns(events []Event, maxBytes int) []compactedTextItem {
	items := make([]compactedTextItem, 0, len(events))
	openTextIndex := -1
	openBytes := 0
	for _, event := range dedupeBySeq(events) {
		if isACPTextEvent(event) {
			chunk := acpTextChunk(event)
			if openTextIndex >= 0 {
				last := &items[openTextIndex]
				if (maxBytes <= 0 || openBytes+len(chunk) <= maxBytes) && canMergeACPTextEvent(last.event, event) {
					if last.event.Seq != 0 && event.Seq != 0 {
						last.deleteSeqs = append(last.deleteSeqs, last.event.Seq)
					}
					last.event = mergeACPTextEvent(last.event, event)
					last.chunks = append(last.chunks, chunk)
					openBytes += len(chunk)
					continue
				}
			}
			items = append(items, compactedTextItem{event: event, chunks: []string{chunk}})
			openTextIndex = len(items) - 1
			openBytes = len(chunk)
			continue
		}
		items = append(items, compactedTextItem{event: event})
		if openTextIndex >= 0 && !keepsACPTextStreamOpen(items[openTextIndex].event, event) {
			openTextIndex = -1
		}
	}
	for i := range items {
		if len(items[i].chunks) < 2 {
			continue
		}
		setACPText(&items[i].event, strings.Join(items[i].chunks, ""))
	}
	return items
}

func acpTextChunk(event Event) string {
	if event.Type == TypeACPThought {
		return event.ACP.Thought
	}
	return event.Content
}

func setACPText(event *Event, text string) {
	if event.Type == TypeACPMessage {
		event.Content = text
		return
	}
	acp := *event.ACP
	acp.Thought = text
	event.ACP = &acp
}

func mergeACPTextEvent(previous, next Event) Event {
	merged := previous
	if next.Seq != 0 {
		merged.Seq = next.Seq
	}
	if !next.At.IsZero() {
		merged.At = next.At
	}
	merged.ACP = mergeAppendedACP(previous.ACP, next.ACP)
	return merged
}

func canMergeACPTextEvent(previous, next Event) bool {
	if next.ProjectionOp == ProjectionReplace || !isProjectableACPTextEvent(previous) || !isProjectableACPTextEvent(next) || previous.Type != next.Type {
		return false
	}
	if previous.SessionID != next.SessionID || previous.ACP.ID != next.ACP.ID {
		return false
	}
	if previous.ProjectionKey != "" && next.ProjectionKey != "" && previous.ProjectionKey != next.ProjectionKey {
		return false
	}
	if previous.ACP.TextRunID != next.ACP.TextRunID {
		return false
	}
	if previous.ACP.AssistantPhase != next.ACP.AssistantPhase {
		return false
	}
	return next.Seq == 0 || previous.Seq == 0 || next.Seq > previous.Seq
}

func isACPTextEvent(event Event) bool {
	return event.Type == TypeACPMessage || (event.Type == TypeACPThought && event.ACP != nil)
}

func isProjectableACPTextEvent(event Event) bool {
	return isACPTextEvent(event) && event.ACP != nil && event.ACP.TextRunID != ""
}

func keepsACPTextStreamOpen(text Event, event Event) bool {
	if text.ACP == nil || event.SessionID != text.SessionID {
		return false
	}
	switch event.Type {
	case TypeAgentSession, TypeAgentTask:
		return true
	case TypeProviderSubagent:
		return event.ProviderSubagent != nil && event.ProviderSubagent.ParentID == text.ACP.ID
	case "acp_tool":
		return event.ACP != nil && event.ACP.ID == text.ACP.ID
	case "acp":
		return event.ACP != nil && event.ACP.ID == text.ACP.ID && acpStatusKeepsTextStreamOpen(event.ACP)
	}
	return false
}

func acpStatusKeepsTextStreamOpen(acp *ACPEvent) bool {
	if acp == nil || acp.Error != "" {
		return false
	}
	if acp.Assistant != "" || acp.Thought != "" || len(acp.Plan) > 0 || len(acp.ToolCalls) > 0 || len(acp.Permissions) > 0 || acp.GoalRequested {
		return false
	}
	switch acp.State {
	case "", "starting", "running":
		return true
	default:
		return false
	}
}

func dedupeBySeq(events []Event) []Event {
	out := make([]Event, 0, len(events))
	bySeq := map[eventSequence]int{}
	for _, event := range events {
		if event.Seq == 0 {
			out = append(out, event)
			continue
		}
		key := eventSequence{sessionID: event.SessionID, seq: event.Seq}
		if idx, ok := bySeq[key]; ok {
			out[idx] = event
			continue
		}
		bySeq[key] = len(out)
		out = append(out, event)
	}
	return out
}

func transcriptItemLess(a, b transcriptItem) bool {
	seqA := cmp.Or(a.event.FirstSeq, a.event.Seq)
	seqB := cmp.Or(b.event.FirstSeq, b.event.Seq)
	if seqA != 0 && seqB != 0 && a.event.SessionID == b.event.SessionID {
		return seqA < seqB
	}
	timeA := eventUnixNano(a.event.At)
	timeB := eventUnixNano(b.event.At)
	if timeA != timeB {
		return timeA < timeB
	}
	if seqA != seqB {
		return seqA < seqB
	}
	return a.index < b.index
}

func eventUnixNano(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixNano()
}
