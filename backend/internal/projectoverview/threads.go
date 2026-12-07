package projectoverview

import (
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const (
	recentCap = 5
	treeDepth = 16
)

// signals is what a thread's latest turn shows of its work.
type signals struct {
	tools     []Tool
	subagents []Subagent
	todo      Todo
	seq       int64
}

func readSignals(events []sessionevents.Event) signals {
	var out signals
	tools := map[string]int{}
	subagents := map[string]int{}
	for _, event := range events {
		out.seq = max(out.seq, event.Seq)
		if event.Plan != nil {
			out.todo = todoOf(event.Plan.Plan, event.Plan.Explanation)
		}
		if event.ACP != nil {
			if event.ACP.Plan != nil {
				out.todo = todoOf(event.ACP.Plan, "")
			}
			for _, call := range event.ACP.ToolCalls {
				tool := Tool{
					ID:        call.ID,
					Tool:      strings.TrimSpace(call.ToolName),
					Title:     strings.TrimSpace(call.Title),
					Kind:      call.Kind,
					Status:    toolStatus(call.Status),
					StartedAt: firstTime(call.StartedAt, event.At),
					UpdatedAt: firstTime(call.UpdatedAt, event.At),
				}
				if tool.Tool == "" {
					tool.Tool = tool.Kind
				}
				if tool.Title == "" {
					tool.Title = tool.Tool
				}
				if i, ok := tools[call.ID]; ok {
					tool.StartedAt = out.tools[i].StartedAt
					out.tools[i] = tool
					continue
				}
				tools[call.ID] = len(out.tools)
				out.tools = append(out.tools, tool)
			}
		}
		if sub := event.ProviderSubagent; sub != nil {
			agent := Subagent{ID: sub.ID, Title: firstText(sub.Name, sub.Task), Status: subagentStatus(sub.Status), StartedAt: event.At, UpdatedAt: event.At}
			if i, ok := subagents[sub.ID]; ok {
				agent.StartedAt = out.subagents[i].StartedAt
				out.subagents[i] = agent
				continue
			}
			subagents[sub.ID] = len(out.subagents)
			out.subagents = append(out.subagents, agent)
		}
	}
	return out
}

func todoOf(plan []sessionevents.PlanEntry, explanation string) Todo {
	todo := Todo{Total: len(plan), Explanation: strings.TrimSpace(explanation)}
	for _, entry := range plan {
		status := entry.Status
		switch status {
		case "completed":
			todo.Completed++
		case "in_progress":
			todo.InProgress++
		default:
			status = "pending"
			todo.Pending++
		}
		todo.Items = append(todo.Items, TodoItem{Content: entry.Content, Status: status})
	}
	return todo
}

func toolStatus(status string) string {
	switch status {
	case "completed":
		return "completed"
	case "failed", "cancelled":
		return "failed"
	}
	return "in_progress"
}

func subagentStatus(status sessionevents.ProviderSubagentStatus) string {
	switch status {
	case sessionevents.SubagentCompleted:
		return "completed"
	case sessionevents.SubagentFailed, sessionevents.SubagentCancelled:
		return "failed"
	}
	return "in_progress"
}

// status names a Local thread's state in Jaz Cloud's words.
func status(state string) string {
	switch state {
	case acp.StateStarting:
		return "queued"
	case acp.StateRunning:
		return "running"
	case acp.StateFailed, acp.StateInterrupted:
		return "failed"
	}
	return "idle"
}

// worker is what a thread's agent is doing, or nil for an idle thread that
// did no tool work in its latest turn.
func worker(state string, thinking bool, sig signals) *Worker {
	w := &Worker{Status: state, Executor: "device", ActiveSubagents: newest(sig.subagents)}
	running := state == "running" || state == "queued"
	for i := len(sig.tools) - 1; i >= 0 && running; i-- {
		if sig.tools[i].Status == "in_progress" {
			w.ActiveTool = &sig.tools[i]
			break
		}
	}
	w.RecentTools = newest(sig.tools)
	w.Thinking = running && thinking
	if state == "idle" && len(w.RecentTools) == 0 && len(w.ActiveSubagents) == 0 {
		return nil
	}
	return w
}

// newest returns up to recentCap items, newest first.
func newest[T any](items []T) []T {
	out := slices.Clone(items[max(0, len(items)-recentCap):])
	slices.Reverse(out)
	return out
}

func overviewState(session storage.Session, waiting bool) string {
	switch status(session.Status) {
	case "running", "queued":
		if waiting {
			return StateNeedsAttention
		}
		return StateWorking
	case "failed":
		return StateNeedsAttention
	}
	switch {
	case session.Archived:
		return StateResolved
	case session.Unread:
		return StateReadyForReview
	}
	return StateIdle
}

// tree nests threads under their parents, keeping their order, and tallies
// each parent's descendants. A thread whose parent is not listed is a root.
func tree(nodes []Thread) []Thread {
	byID := make(map[string]Thread, len(nodes))
	children := map[string][]string{}
	for _, node := range nodes {
		byID[node.ID] = node
	}
	var roots []string
	for _, node := range nodes {
		if _, ok := byID[node.ParentThreadID]; ok && node.ParentThreadID != node.ID {
			children[node.ParentThreadID] = append(children[node.ParentThreadID], node.ID)
			continue
		}
		roots = append(roots, node.ID)
	}
	visited := map[string]bool{}
	var build func(id string, depth int) (Thread, ChildTally)
	build = func(id string, depth int) (Thread, ChildTally) {
		visited[id] = true
		node := byID[id]
		var tally ChildTally
		for _, childID := range children[id] {
			if visited[childID] || depth >= treeDepth {
				continue
			}
			child, sub := build(childID, depth+1)
			node.Children = append(node.Children, child)
			tally.Total += 1 + sub.Total
			tally.Working += sub.Working
			tally.Done += sub.Done
			switch child.OverviewState {
			case StateWorking:
				tally.Working++
			case StateNeedsAttention:
			default:
				tally.Done++
			}
		}
		if tally.Total > 0 {
			node.ChildTally = &tally
		}
		return node, tally
	}
	out := []Thread{}
	for _, id := range roots {
		node, _ := build(id, 0)
		out = append(out, node)
	}
	for _, node := range nodes {
		if !visited[node.ID] {
			root, _ := build(node.ID, 0)
			out = append(out, root)
		}
	}
	return out
}

func firstTime(values ...time.Time) time.Time {
	for _, value := range values {
		if !value.IsZero() {
			return value
		}
	}
	return time.Time{}
}

func firstText(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}
