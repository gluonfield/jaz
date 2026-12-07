package storage

import (
	"context"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

type SessionOverview struct {
	SessionID          string
	PresentationEvents []sessionevents.Event
	AgentEvents        []sessionevents.Event
	Threads            []OverviewThread
	SubagentEvents     []sessionevents.Event
}

type OverviewThread struct {
	ID              string
	Slug            string
	Title           string
	Status          string
	ACPAgent        string
	Model           string
	ReasoningEffort string
	Archived        bool
	UpdatedAt       time.Time
}

type SessionOverviewReader interface {
	LoadSessionOverview(context.Context, string) (SessionOverview, error)
}

type ChildThreadTitle struct {
	ID    string
	Title string
}
