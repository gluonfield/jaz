package protocol

import "cmp"

func mergeAppendedACP(previous, next *ACPEvent) *ACPEvent {
	if previous == nil {
		return next
	}
	if next == nil {
		return previous
	}
	merged := *next
	merged.Origin = cmp.Or(next.Origin, previous.Origin)
	merged.ID = cmp.Or(next.ID, previous.ID)
	merged.Slug = cmp.Or(next.Slug, previous.Slug)
	merged.Title = cmp.Or(next.Title, previous.Title)
	merged.ParentID = cmp.Or(next.ParentID, previous.ParentID)
	merged.Agent = cmp.Or(next.Agent, previous.Agent)
	merged.SessionID = cmp.Or(next.SessionID, previous.SessionID)
	merged.ModelProvider = cmp.Or(next.ModelProvider, previous.ModelProvider)
	merged.Model = cmp.Or(next.Model, previous.Model)
	merged.ReasoningEffort = cmp.Or(next.ReasoningEffort, previous.ReasoningEffort)
	merged.State = cmp.Or(next.State, previous.State)
	merged.StopReason = cmp.Or(next.StopReason, previous.StopReason)
	merged.Assistant = cmp.Or(next.Assistant, previous.Assistant)
	merged.Thought = cmp.Or(next.Thought, previous.Thought)
	merged.TextRunID = cmp.Or(next.TextRunID, previous.TextRunID)
	merged.AssistantPhase = cmp.Or(next.AssistantPhase, previous.AssistantPhase)
	merged.Error = cmp.Or(next.Error, previous.Error)
	merged.Modes.CurrentModeID = cmp.Or(next.Modes.CurrentModeID, previous.Modes.CurrentModeID)
	merged.Modes.PlanModeID = cmp.Or(next.Modes.PlanModeID, previous.Modes.PlanModeID)
	if next.Modes.AvailableModes == nil {
		merged.Modes.AvailableModes = previous.Modes.AvailableModes
	}
	if next.Plan == nil {
		merged.Plan = previous.Plan
	}
	if next.ToolCalls == nil {
		merged.ToolCalls = previous.ToolCalls
	}
	if next.Permissions == nil {
		merged.Permissions = previous.Permissions
	}
	merged.GoalRequested = next.GoalRequested || previous.GoalRequested
	merged.Images = appendDistinct(previous.Images, next.Images)
	merged.Citations = appendDistinct(previous.Citations, next.Citations)
	merged.SuggestedPrompt = cmp.Or(next.SuggestedPrompt, previous.SuggestedPrompt)
	if next.LastEventAt.IsZero() {
		merged.LastEventAt = previous.LastEventAt
	}
	if next.LastToolAt.IsZero() {
		merged.LastToolAt = previous.LastToolAt
	}
	if next.TurnStartedAt.IsZero() {
		merged.TurnStartedAt = previous.TurnStartedAt
	}
	return &merged
}

func appendDistinct[T comparable](previous, next []T) []T {
	if len(next) == 0 {
		return previous
	}
	out := make([]T, 0, len(previous)+len(next))
	seen := make(map[T]struct{}, cap(out))
	for _, chunk := range [][]T{previous, next} {
		for _, value := range chunk {
			if _, duplicate := seen[value]; duplicate {
				continue
			}
			seen[value] = struct{}{}
			out = append(out, value)
		}
	}
	return out
}
