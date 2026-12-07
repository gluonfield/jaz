package protocol

import "time"

type GoalStatus string

const (
	StatusRequested     GoalStatus = "requested"
	StatusActive        GoalStatus = "active"
	StatusPaused        GoalStatus = "paused"
	StatusBlocked       GoalStatus = "blocked"
	StatusUsageLimited  GoalStatus = "usageLimited"
	StatusBudgetLimited GoalStatus = "budgetLimited"
	StatusComplete      GoalStatus = "complete"
)

type GoalState struct {
	Identity
	Budget
	Timestamps
	TimeUsedSeconds int64 `json:"time_used_seconds,omitempty"`
}

type GoalIdentity struct {
	ID        string     `json:"id,omitempty"`
	ThreadID  string     `json:"thread_id,omitempty"`
	Objective string     `json:"objective,omitempty"`
	Status    GoalStatus `json:"status"`
}

type GoalBudget struct {
	TokenBudget     *int64 `json:"token_budget,omitempty"`
	TokensUsed      int64  `json:"tokens_used,omitempty"`
	RemainingTokens *int64 `json:"remaining_tokens,omitempty"`
}

type GoalTimestamps struct {
	CreatedAt   time.Time `json:"created_at,omitzero"`
	UpdatedAt   time.Time `json:"updated_at,omitzero"`
	CompletedAt time.Time `json:"completed_at,omitzero"`
}

type PublicGoal struct {
	ID              string     `json:"id,omitempty"`
	ThreadID        string     `json:"thread_id,omitempty"`
	Objective       string     `json:"objective,omitempty"`
	Status          GoalStatus `json:"status"`
	TokenBudget     *int64     `json:"token_budget,omitempty"`
	TokensUsed      int64      `json:"tokens_used,omitempty"`
	RemainingTokens *int64     `json:"remaining_tokens,omitempty"`
	TimeUsedSeconds int64      `json:"time_used_seconds,omitempty"`
}

type (
	Identity   = GoalIdentity
	Budget     = GoalBudget
	Timestamps = GoalTimestamps
)
