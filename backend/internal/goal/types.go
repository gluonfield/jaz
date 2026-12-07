package goal

import (
	"strings"

	"github.com/gluonfield/jaz/protocol"
)

type (
	Status      = protocol.GoalStatus
	State       = protocol.GoalState
	Identity    = protocol.GoalIdentity
	Budget      = protocol.GoalBudget
	Timestamps  = protocol.GoalTimestamps
	PublicState = protocol.PublicGoal
)

const (
	StatusRequested     = protocol.StatusRequested
	StatusActive        = protocol.StatusActive
	StatusPaused        = protocol.StatusPaused
	StatusBlocked       = protocol.StatusBlocked
	StatusUsageLimited  = protocol.StatusUsageLimited
	StatusBudgetLimited = protocol.StatusBudgetLimited
	StatusComplete      = protocol.StatusComplete
)

func PublicStateFrom(state *State) *PublicState {
	normalized := NormalizeState(state)
	if normalized == nil {
		return nil
	}
	return &PublicState{
		ID:              normalized.ID,
		ThreadID:        normalized.ThreadID,
		Objective:       normalized.Objective,
		Status:          normalized.Status,
		TokenBudget:     normalized.TokenBudget,
		TokensUsed:      normalized.TokensUsed,
		RemainingTokens: normalized.RemainingTokens,
		TimeUsedSeconds: normalized.TimeUsedSeconds,
	}
}

func NormalizeStatus(status string) Status {
	switch Status(strings.TrimSpace(status)) {
	case StatusRequested:
		return StatusRequested
	case StatusActive:
		return StatusActive
	case StatusPaused:
		return StatusPaused
	case StatusBlocked:
		return StatusBlocked
	case StatusUsageLimited:
		return StatusUsageLimited
	case StatusBudgetLimited:
		return StatusBudgetLimited
	case StatusComplete:
		return StatusComplete
	case Status("usage_limited"):
		return StatusUsageLimited
	case Status("budget_limited"):
		return StatusBudgetLimited
	case Status("completed"):
		return StatusComplete
	case Status("running"):
		return StatusActive
	default:
		return ""
	}
}

func NormalizeState(state *State) *State {
	if state == nil {
		return nil
	}
	out := *state
	out.Status = NormalizeStatus(string(out.Status))
	if out.Status == "" ||
		out.TokensUsed < 0 ||
		out.TimeUsedSeconds < 0 ||
		negativeInt(out.RemainingTokens) {
		return nil
	}
	if out.TokenBudget != nil {
		budget := *out.TokenBudget
		if budget < 0 {
			return nil
		}
		remaining := budget - out.TokensUsed
		if remaining < 0 {
			remaining = 0
		}
		out.RemainingTokens = &remaining
		if out.Status == StatusActive && out.TokensUsed >= budget {
			out.Status = StatusBudgetLimited
		}
	}
	return &out
}

func CompleteSnapshot(state *State) bool {
	normalized := NormalizeState(state)
	return normalized != nil && normalized.Objective != "" && normalized.Status != StatusRequested
}

func Active(state *State) bool {
	normalized := NormalizeState(state)
	return normalized != nil &&
		normalized.Objective != "" &&
		normalized.Status != StatusRequested &&
		normalized.Status != StatusComplete
}

// Continuable reports whether an automatic goal continuation turn should run.
func Continuable(state *State) bool {
	normalized := NormalizeState(state)
	return normalized != nil && normalized.Objective != "" && normalized.Status == StatusActive
}

func negativeInt(value *int64) bool {
	return value != nil && *value < 0
}
