package sessionevents

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

var compactBaseTime = time.Date(2026, 6, 14, 12, 0, 0, 0, time.UTC)

func compactAt(seq int64) time.Time {
	return compactBaseTime.Add(time.Duration(seq) * time.Second)
}

func compactACP(seq int64, eventType, content string, acp *ACPEvent) Event {
	return Event{
		Seq:       seq,
		SessionID: "thread",
		Type:      eventType,
		Content:   content,
		ACP:       acp,
		At:        compactAt(seq),
	}
}

func compactACPTextRun(seq int64, eventType, content, textRunID string, acp *ACPEvent) Event {
	acp.TextRunID = textRunID
	return compactACP(seq, eventType, content, acp)
}

func compactACPState(id, state string) *ACPEvent {
	return &ACPEvent{
		ID:        id,
		Slug:      id,
		Agent:     "codex",
		SessionID: "acp-" + id,
		State:     state,
	}
}

func TestCompactTranscriptMergesACPTextWithSameRunID(t *testing.T) {
	got := CompactTranscript([]Event{
		compactACPTextRun(1, "acp_message", "Hel", "message:m1", compactACPState("thread", "running")),
		compactACPTextRun(2, "acp_message", "lo", "message:m1", compactACPState("thread", "running")),
		compactACPTextRun(3, "acp_thought", "", "message:t1", func() *ACPEvent {
			acp := compactACPState("thread", "running")
			acp.Thought = "Rea"
			return acp
		}()),
		compactACPTextRun(4, "acp_thought", "", "message:t1", func() *ACPEvent {
			acp := compactACPState("thread", "running")
			acp.Thought = "son"
			return acp
		}()),
	})

	if len(got) != 2 {
		t.Fatalf("len = %d, want 2: %#v", len(got), got)
	}
	if got[0].Seq != 2 || got[0].Content != "Hello" {
		t.Fatalf("merged message = seq %d content %q", got[0].Seq, got[0].Content)
	}
	if got[1].Seq != 4 || got[1].ACP == nil || got[1].ACP.Thought != "Reason" {
		t.Fatalf("merged thought = %#v", got[1])
	}
}

func TestCompactTranscriptPreservesThoughtToolThoughtOrder(t *testing.T) {
	thought := func(seq int64, textRunID, text string) Event {
		acp := compactACPState("thread", "running")
		acp.Thought = text
		return compactACPTextRun(seq, TypeACPThought, "", textRunID, acp)
	}
	tool := compactACPState("thread", "running")
	tool.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Inspect", Status: "completed"}}

	got := CompactTranscript([]Event{
		thought(1, "message:reasoning-before", "Inspect "),
		thought(2, "message:reasoning-before", "the code"),
		compactACP(3, "acp_tool", "", tool),
		thought(4, "message:reasoning-after", "Apply the result"),
	})

	if len(got) != 3 {
		t.Fatalf("len = %d, want 3: %#v", len(got), got)
	}
	if got[0].Seq != 2 || got[0].ACP.Thought != "Inspect the code" {
		t.Fatalf("first thought = %#v", got[0])
	}
	if got[1].Seq != 3 || got[1].Type != "acp_tool" {
		t.Fatalf("tool = %#v", got[1])
	}
	if got[2].Seq != 4 || got[2].ACP.Thought != "Apply the result" {
		t.Fatalf("second thought = %#v", got[2])
	}
}

func TestProjectorOwnsAppendAndBoundaryIdentity(t *testing.T) {
	projector := NewProjector()
	first, _ := projector.Apply(compactACPTextRun(1, TypeACPMessage, "Hel", "message:m1", compactACPState("thread", "running")))
	delta, _ := projector.Apply(compactACPTextRun(2, TypeACPMessage, "lo", "message:m1", compactACPState("thread", "running")))
	projector.Apply(compactACP(3, "acp", "", compactACPState("thread", "idle")))
	afterBoundary, _ := projector.Apply(compactACPTextRun(4, TypeACPMessage, "again", "message:m1", compactACPState("thread", "running")))

	if first.ProjectionKey == "" || first.ProjectionOp != ProjectionAppend {
		t.Fatalf("first projection = %#v", first)
	}
	if delta.ProjectionKey != first.ProjectionKey || delta.ProjectionOp != ProjectionAppend {
		t.Fatalf("delta projection = %#v, first = %#v", delta, first)
	}
	if afterBoundary.ProjectionKey == first.ProjectionKey {
		t.Fatalf("terminal boundary reused projection identity %q", first.ProjectionKey)
	}
	events := projector.Events()
	if len(events) != 3 || events[0].Content != "Hello" || events[2].Content != "again" {
		t.Fatalf("projected events = %#v", events)
	}
}

func TestAnnotatorExpandsSparseProviderSubagentUpdates(t *testing.T) {
	annotator := Annotator{}
	first := annotator.Annotate(Event{
		SessionID: "thread", Type: TypeProviderSubagent,
		ProviderSubagent: &ProviderSubagentEvent{Provider: "codex", ID: "worker", Name: "Newton", Task: "audit", Status: "running"},
	})
	next := annotator.Annotate(Event{
		SessionID: "thread", Type: TypeProviderSubagent,
		ProviderSubagent: &ProviderSubagentEvent{Provider: "codex", ID: "worker", Status: "completed"},
	})
	if first.ProjectionKey == "" || next.ProjectionOp != ProjectionReplace {
		t.Fatalf("projection metadata = %#v, %#v", first, next)
	}
	if next.ProviderSubagent.Name != "Newton" || next.ProviderSubagent.Task != "audit" || next.ProviderSubagent.Status != "completed" {
		t.Fatalf("expanded update = %#v", next.ProviderSubagent)
	}
}

func TestAnnotatorKeepsProviderStateAcrossUnrelatedACPStatus(t *testing.T) {
	annotator := Annotator{}
	annotator.Annotate(Event{
		SessionID: "parent", Type: TypeProviderSubagent,
		ProviderSubagent: &ProviderSubagentEvent{Provider: "codex", ID: "worker", Name: "Newton", Task: "audit", Status: "running"},
	})
	annotator.Annotate(Event{
		SessionID: "parent", Type: "acp",
		ACP: &ACPEvent{ID: "other-child", ParentID: "parent", State: "idle"},
	})
	next := annotator.Annotate(Event{
		SessionID: "parent", Type: TypeProviderSubagent,
		ProviderSubagent: &ProviderSubagentEvent{Provider: "codex", ID: "worker", Summary: "still working"},
	})
	if next.ProviderSubagent.Name != "Newton" || next.ProviderSubagent.Task != "audit" {
		t.Fatalf("unrelated status erased provider state: %#v", next.ProviderSubagent)
	}
}

func TestLatestACPTurnUsesTerminalStatusesAsDurableBoundaries(t *testing.T) {
	events := []Event{
		compactACP(1, TypeACPMessage, "old", compactACPState("thread", "running")),
		compactACP(2, "acp", "", compactACPState("thread", "idle")),
		compactACPTextRun(3, TypeACPMessage, "new ", "message:new", compactACPState("thread", "running")),
		compactACPTextRun(4, TypeACPMessage, "answer", "message:new", compactACPState("thread", "running")),
		compactACP(5, "acp", "", compactACPState("thread", "idle")),
	}
	got := LatestACPTurn(events, "thread")
	if len(got) != 2 || got[0].Content != "new answer" || got[1].ACP == nil || got[1].ACP.State != "idle" {
		t.Fatalf("latest turn = %#v", got)
	}
}

func TestAnnotatorGivesRestartedTextRunsDistinctKeysAtTheSameTime(t *testing.T) {
	annotator := Annotator{}
	at := time.Unix(100, 0)
	first := annotator.Annotate(Event{
		SessionID: "thread", Type: TypeACPMessage, Content: "before", At: at,
		ACP: &ACPEvent{ID: "thread", TextRunID: "message:one", State: "running"},
	})
	annotator.Annotate(Event{
		SessionID: "thread", Type: "acp", At: at,
		ACP: &ACPEvent{ID: "thread", State: "idle"},
	})
	after := annotator.Annotate(Event{
		SessionID: "thread", Type: TypeACPMessage, Content: "after", At: at,
		ACP: &ACPEvent{ID: "thread", TextRunID: "message:one", State: "running"},
	})
	if first.ProjectionKey == after.ProjectionKey {
		t.Fatalf("restarted run reused projection key %q", first.ProjectionKey)
	}
}

func TestCompactTranscriptDoesNotMergeACPTextWithoutRunID(t *testing.T) {
	got := CompactTranscript([]Event{
		compactACP(1, "acp_message", "Hel", compactACPState("thread", "running")),
		compactACP(2, "acp_message", "lo", compactACPState("thread", "running")),
	})

	if len(got) != 2 {
		t.Fatalf("len = %d, want 2: %#v", len(got), got)
	}
	if got[0].Content != "Hel" || got[1].Content != "lo" {
		t.Fatalf("events merged without run id: %#v", got)
	}
}

func TestSplitTextEventPreservesUTF8AndProjection(t *testing.T) {
	event := Event{
		SessionID: "thread", Type: TypeACPMessage, Content: "aé🙂b",
		ACP:           &ACPEvent{ID: "agent", TextRunID: "message:one"},
		ProjectionKey: "text:one", ProjectionOp: ProjectionAppend,
	}
	parts := SplitTextEvent(event, 4)
	if len(parts) < 2 {
		t.Fatalf("parts = %#v", parts)
	}
	var joined string
	for _, part := range parts {
		if !utf8.ValidString(part.Content) || len(part.Content) > 4 || part.ProjectionKey != event.ProjectionKey || part.ProjectionOp != ProjectionAppend {
			t.Fatalf("part = %#v", part)
		}
		joined += part.Content
	}
	if joined != event.Content {
		t.Fatalf("joined = %q, want %q", joined, event.Content)
	}
}

func TestCompactTranscriptKeepsHiddenOwnStatusAsTextBoundary(t *testing.T) {
	got := CompactTranscript([]Event{
		compactACP(1, "acp_message", "Memory confirms ", compactACPState("thread", "running")),
		compactACP(2, "acp", "", compactACPState("thread", "idle")),
		compactACP(3, "acp", "", compactACPState("thread", "running")),
		compactACP(4, "acp_message", "the ACP surface itself.", compactACPState("thread", "running")),
	})

	if len(got) != 3 {
		t.Fatalf("len = %d, want 3: %#v", len(got), got)
	}
	if got[0].Seq != 1 || got[0].Content != "Memory confirms " {
		t.Fatalf("first message = %#v", got[0])
	}
	if got[1].Type != "acp" || got[1].Seq != 3 || got[1].ACP.State != "running" {
		t.Fatalf("latest hidden status should remain at seq 3: %#v", got[1])
	}
	if got[2].Seq != 4 || got[2].Content != "the ACP surface itself." {
		t.Fatalf("second message = %#v", got[2])
	}
}

func TestCompactTextChunksKeepsHiddenOwnStatusAsTextBoundary(t *testing.T) {
	events := []Event{
		compactACP(1, "acp_message", "Memory confirms ", compactACPState("thread", "running")),
		compactACP(2, "acp", "", compactACPState("thread", "idle")),
		compactACP(3, "acp", "", compactACPState("thread", "running")),
		compactACP(4, "acp_message", "the ACP surface itself.", compactACPState("thread", "running")),
	}

	got := CompactTextChunks(events)
	if len(got) != 4 {
		t.Fatalf("len = %d, want 4: %#v", len(got), got)
	}
	if got[0].Seq != 1 || got[0].Content != "Memory confirms " {
		t.Fatalf("first message = %#v", got[0])
	}
	if got[1].Type != "acp" || got[1].Seq != 2 || got[2].Type != "acp" || got[2].Seq != 3 {
		t.Fatalf("hidden statuses should remain separate: %#v", got[1:3])
	}
	if got[3].Seq != 4 || got[3].Content != "the ACP surface itself." {
		t.Fatalf("second message = %#v", got[3])
	}

}

func TestCompactTextChunksKeepsToolSeparatedMessages(t *testing.T) {
	pendingTool := compactACPState("thread", "running")
	pendingTool.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Read file", Status: "pending"}}
	doneTool := compactACPState("thread", "running")
	doneTool.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Read file", Status: "completed"}}

	events := []Event{
		compactACPTextRun(1, "acp_message", "Hel", "message:first", compactACPState("thread", "running")),
		compactACPTextRun(2, "acp_message", "lo", "message:first", compactACPState("thread", "running")),
		compactACP(3, "acp_tool", "", pendingTool),
		compactACP(4, "acp_tool", "", doneTool),
		compactACPTextRun(5, "acp_message", "Done.", "message:second", compactACPState("thread", "running")),
		compactACPTextRun(6, "acp_message", "Next", "message:second", compactACPState("thread", "running")),
		compactACPTextRun(8, "acp_message", "gap", "message:gap", compactACPState("thread", "running")),
	}
	got := CompactTextChunks(events)

	if len(got) != 5 {
		t.Fatalf("len = %d, want 5: %#v", len(got), got)
	}
	if got[0].Seq != 2 || got[0].Content != "Hello" {
		t.Fatalf("first merged text = %#v", got[0])
	}
	if got[1].Seq != 3 || got[2].Seq != 4 {
		t.Fatalf("tool events should be preserved separately: %#v", got[1:3])
	}
	if got[3].Seq != 6 || got[3].Content != "Done.Next" {
		t.Fatalf("second merged text = %#v", got[3])
	}
	if got[4].Seq != 8 || got[4].Content != "gap" {
		t.Fatalf("gap event should not merge: %#v", got[4])
	}
}

func TestCompactTranscriptKeepsToolSeparatedMessages(t *testing.T) {
	toolACP := compactACPState("thread", "running")
	toolACP.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Read file", Status: "pending"}}
	got := CompactTranscript([]Event{
		compactACP(1, "acp_message", "I'll inspect the docs.", compactACPState("thread", "running")),
		compactACP(2, "acp_tool", "", toolACP),
		compactACP(3, "acp_message", "Here is the result.", compactACPState("thread", "running")),
		compactACP(5, "acp_message", "gap", compactACPState("thread", "running")),
	})

	if len(got) != 4 {
		t.Fatalf("len = %d, want 4: %#v", len(got), got)
	}
	if got[0].Seq != 1 || got[0].Content != "I'll inspect the docs." {
		t.Fatalf("first message = %#v", got[0])
	}
	if got[1].Seq != 2 || got[1].Type != "acp_tool" {
		t.Fatalf("tool event = %#v", got[1])
	}
	if got[2].Seq != 3 || got[2].Content != "Here is the result." {
		t.Fatalf("second message = %#v", got[2])
	}
	if got[3].Seq != 5 || got[3].Content != "gap" {
		t.Fatalf("gap message = %#v", got[3])
	}
}

func TestCompactTranscriptDoesNotSplitWordsAcrossToolEvents(t *testing.T) {
	toolACP := compactACPState("thread", "running")
	toolACP.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Read file", Status: "completed"}}
	got := CompactTranscript([]Event{
		compactACPTextRun(1, "acp_message", "message chunks, t", "message:m1", compactACPState("thread", "running")),
		compactACP(2, "acp_tool", "", toolACP),
		compactACPTextRun(3, "acp_message", "ool calls, and status updates", "message:m1", compactACPState("thread", "running")),
	})

	if len(got) != 2 {
		t.Fatalf("len = %d, want 2: %#v", len(got), got)
	}
	if got[0].Type != "acp_tool" {
		t.Fatalf("tool event should be preserved: %#v", got[0])
	}
	if got[1].Content != "message chunks, tool calls, and status updates" {
		t.Fatalf("merged message = %q", got[1].Content)
	}
}

func TestCompactTranscriptDoesNotSplitWordsAcrossCoalescedToolGap(t *testing.T) {
	toolACP := compactACPState("thread", "running")
	toolACP.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Read file", Status: "completed"}}
	got := CompactTranscript([]Event{
		compactACPTextRun(1, "acp_message", "message chunks, t", "message:m1", compactACPState("thread", "running")),
		compactACP(3, "acp_tool", "", toolACP),
		compactACPTextRun(4, "acp_message", "ool calls", "message:m1", compactACPState("thread", "running")),
	})

	if len(got) != 2 || got[1].Content != "message chunks, tool calls" {
		t.Fatalf("compacted events = %#v", got)
	}
}

func TestCompactTranscriptDoesNotSplitMessagesAcrossSessionState(t *testing.T) {
	for _, state := range []Event{
		{Seq: 2, SessionID: "thread", Type: TypeAgentSession, AgentSession: &AgentSession{}, At: compactAt(2)},
		{Seq: 2, SessionID: "thread", Type: TypeAgentTask, AgentTask: &AgentTask{ID: "task"}, At: compactAt(2)},
	} {
		got := CompactTranscript([]Event{
			compactACPTextRun(1, TypeACPMessage, "Hi there", "message:m1", compactACPState("thread", "running")),
			state,
			compactACPTextRun(3, TypeACPMessage, ". What do you need?", "message:m1", compactACPState("thread", "idle")),
		})

		if len(got) != 2 || got[0].Type != state.Type || got[1].Content != "Hi there. What do you need?" {
			t.Fatalf("%s split the message: %#v", state.Type, got)
		}
	}
}

func TestCompactTranscriptKeepsTaskSurfaceAsTextBoundary(t *testing.T) {
	planACP := compactACPState("thread", "running")
	planACP.Plan = []PlanEntry{{Content: "Inspect files", Status: "completed"}}
	got := CompactTranscript([]Event{
		compactACP(1, "acp_message", "before", compactACPState("thread", "running")),
		compactACP(2, "acp", "", planACP),
		compactACP(3, "acp_message", "after", compactACPState("thread", "running")),
	})

	if len(got) != 3 {
		t.Fatalf("len = %d, want 3: %#v", len(got), got)
	}
	if got[0].Content != "before" || got[2].Content != "after" {
		t.Fatalf("messages crossed task surface: %#v", got)
	}
}

func TestCompactTranscriptKeepsTaskSurfaceBetweenOneTextRun(t *testing.T) {
	planACP := compactACPState("thread", "running")
	planACP.Plan = []PlanEntry{{Content: "Inspect files", Status: "completed"}}
	got := CompactTranscript([]Event{
		compactACPTextRun(1, TypeACPMessage, "before", "message:m1", compactACPState("thread", "running")),
		compactACP(2, "acp", "", planACP),
		compactACPTextRun(3, TypeACPMessage, "after", "message:m1", compactACPState("thread", "running")),
	})

	if len(got) != 3 || got[0].Content != "before" || got[1].Type != "acp" || got[2].Content != "after" {
		t.Fatalf("compacted events = %#v", got)
	}
}

func TestCompactTranscriptDoesNotMergeAcrossSessions(t *testing.T) {
	other := compactACP(2, "acp_message", "two", compactACPState("thread", "running"))
	other.SessionID = "other"
	got := CompactTranscript([]Event{
		compactACP(1, "acp_message", "one", compactACPState("thread", "running")),
		other,
	})

	if len(got) != 2 {
		t.Fatalf("len = %d, want 2: %#v", len(got), got)
	}
	if got[0].Content != "one" || got[1].Content != "two" {
		t.Fatalf("messages crossed sessions: %#v", got)
	}
}

func TestCompactTranscriptKeepsOtherSessionSubagentAsTextBoundary(t *testing.T) {
	subagent := Event{
		Seq:       2,
		SessionID: "other",
		Type:      TypeProviderSubagent,
		ProviderSubagent: &ProviderSubagentEvent{
			Provider: "codex",
			ID:       "worker",
			ParentID: "thread",
			Status:   "running",
		},
		At: compactAt(2),
	}

	got := CompactTranscript([]Event{
		compactACP(1, "acp_message", "one", compactACPState("thread", "running")),
		subagent,
		compactACP(2, "acp_message", "two", compactACPState("thread", "running")),
	})

	if len(got) != 3 {
		t.Fatalf("len = %d, want 3: %#v", len(got), got)
	}
	if got[0].Content != "one" || got[2].Content != "two" {
		t.Fatalf("messages crossed other-session subagent: %#v", got)
	}
}

func TestCompactTranscriptCoalescesSemanticUpdates(t *testing.T) {
	pendingTool := compactACPState("thread", "running")
	pendingTool.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Read file", Status: "pending"}}
	doneTool := compactACPState("thread", "running")
	doneTool.ToolCalls = []ACPToolCall{{ID: "tool-1", Title: "Read file", Status: "completed"}}
	planA := compactACPState("thread", "running")
	planA.Plan = []ACPPlanEntry{{Content: "first"}}
	planB := compactACPState("thread", "running")
	planB.Plan = []ACPPlanEntry{{Content: "second"}}

	got := CompactTranscript([]Event{
		compactACP(1, "acp", "", compactACPState("thread", "running")),
		compactACP(2, "acp", "", compactACPState("thread", "idle")),
		compactACP(3, "acp_tool", "", pendingTool),
		compactACP(4, "acp_tool", "", doneTool),
		compactACP(5, "acp", "", planA),
		compactACP(6, "acp", "", planB),
		{
			Seq:        7,
			SessionID:  "thread",
			Type:       "permission_request",
			Permission: &ACPPermission{ID: "perm-1", Title: "Approve"},
			At:         compactAt(7),
		},
		{
			Seq:        8,
			SessionID:  "thread",
			Type:       "permission_response",
			Permission: &ACPPermission{ID: "perm-1", Status: "selected"},
			At:         compactAt(8),
		},
	})

	if len(got) != 5 {
		t.Fatalf("len = %d, want 5: %#v", len(got), got)
	}
	if got[0].Seq != 2 || got[0].ACP.State != "idle" {
		t.Fatalf("status event = %#v", got[0])
	}
	if got[1].Seq != 4 || got[1].ACP.ToolCalls[0].Status != "completed" {
		t.Fatalf("tool event = %#v", got[1])
	}
	if got[2].Seq != 6 || got[2].ACP.Plan[0].Content != "second" {
		t.Fatalf("plan event = %#v", got[2])
	}
	if got[3].Type != "permission_request" || got[4].Type != "permission_response" {
		t.Fatalf("permission events = %#v", got[3:])
	}
}

func TestPermissionEventsRemainDistinctTranscriptHistory(t *testing.T) {
	for _, eventType := range []string{"permission_request", "permission_response"} {
		event := EnsureStatelessProjection(Event{
			SessionID: "thread",
			Type:      eventType,
			Permission: &ACPPermission{
				ID: "perm-1",
			},
		})
		if event.ProjectionKey != "" {
			t.Fatalf("%s received projection key %q", eventType, event.ProjectionKey)
		}
		if key := StorageCoalesceKey(event); key != "" {
			t.Fatalf("%s received storage key %q", eventType, key)
		}
	}
}

func TestStoragePreservesTerminalTurnBoundaries(t *testing.T) {
	terminal := EnsureStatelessProjection(Event{
		SessionID: "thread", Type: "acp", ACP: &ACPEvent{ID: "thread", State: "idle"},
	})
	if key := StorageCoalesceKey(terminal); key != "" {
		t.Fatalf("terminal status lost its turn boundary to storage key %q", key)
	}
}

func TestCompactTranscriptCoalescesACPProgressClear(t *testing.T) {
	plan := compactACPState("thread", "running")
	plan.Plan = []ACPPlanEntry{{Content: "first"}}
	clear := compactACPState("thread", "running")
	clear.Plan = []ACPPlanEntry{}

	got := CompactTranscript([]Event{
		compactACP(1, "acp", "", plan),
		compactACP(2, "acp", "", clear),
	})

	if len(got) != 1 {
		t.Fatalf("len = %d, want 1: %#v", len(got), got)
	}
	if got[0].Seq != 2 || got[0].ACP == nil || got[0].ACP.Plan == nil || len(got[0].ACP.Plan) != 0 {
		t.Fatalf("clear event = %#v", got[0])
	}
}

func TestCompactTranscriptCoalescesProviderSubagent(t *testing.T) {
	got := CompactTranscript([]Event{
		{
			Seq:              1,
			SessionID:        "thread",
			Type:             TypeProviderSubagent,
			ProviderSubagent: &ProviderSubagentEvent{Provider: "codex", ID: "worker-1", Name: "Newton", Task: "next_rigidity", Prompt: "inspect", Status: "running"},
			At:               compactAt(1),
		},
		{
			Seq:              2,
			SessionID:        "thread",
			Type:             TypeProviderSubagent,
			ProviderSubagent: &ProviderSubagentEvent{Provider: "codex", ID: "worker-1", Status: "completed"},
			At:               compactAt(2),
		},
	})

	if len(got) != 1 {
		t.Fatalf("len = %d, want 1: %#v", len(got), got)
	}
	if got[0].Seq != 2 ||
		got[0].ProviderSubagent == nil ||
		got[0].ProviderSubagent.Status != "completed" ||
		got[0].ProviderSubagent.Name != "Newton" ||
		got[0].ProviderSubagent.Task != "next_rigidity" ||
		got[0].ProviderSubagent.Prompt != "inspect" {
		t.Fatalf("subagent event = %#v", got[0])
	}
}

func TestACPEventMarshalPreservesExplicitEmptyPlan(t *testing.T) {
	withoutPlan, err := json.Marshal(ACPEvent{ID: "thread", Agent: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(withoutPlan), `"plan"`) {
		t.Fatalf("plan-less event encoded plan: %s", withoutPlan)
	}

	withEmptyPlan, err := json.Marshal(ACPEvent{ID: "thread", Agent: "codex", Plan: []ACPPlanEntry{}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(withEmptyPlan), `"plan":[]`) {
		t.Fatalf("empty plan was not preserved: %s", withEmptyPlan)
	}
}
