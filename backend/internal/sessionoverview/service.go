package sessionoverview

import (
	"context"
	"errors"
	"sort"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type LiveReader interface {
	HydrationJobs([]string) map[string]acp.HydrationView
}

type PluginViewReader interface {
	View(string) (string, error)
}

type Store interface {
	storage.SessionOverviewReader
	ListRunningBotChildren(ctx context.Context, workspaceID, botID string) ([]storage.ChildThreadTitle, error)
}

type Service struct {
	store   Store
	live    LiveReader
	plugins PluginViewReader
}

type View struct {
	AgentEvents []sessionevents.Event
	PluginViews []sessionevents.PluginView
	Threads     []Thread
	Subagents   []Subagent
}

type Thread struct {
	ID              string
	Slug            string
	Title           string
	Agent           string
	Model           string
	ReasoningEffort string
	State           string
	Archived        bool
	TurnStartedAt   time.Time
	UpdatedAt       time.Time
	LastEventAt     time.Time
}

type Subagent struct {
	sessionevents.ProviderSubagentEvent
	Seq       int64
	Key       string
	UpdatedAt time.Time
}

func NewService(store Store, live LiveReader, plugins PluginViewReader) *Service {
	return &Service{store: store, live: live, plugins: plugins}
}

func (s *Service) WorkingTitles(ctx context.Context, workspaceID, botID string) ([]string, error) {
	children, err := s.store.ListRunningBotChildren(ctx, workspaceID, botID)
	if err != nil {
		return nil, err
	}
	titles := make([]string, 0, len(children))
	if len(children) == 0 {
		return titles, nil
	}
	ids := make([]string, len(children))
	for i, child := range children {
		ids[i] = child.ID
	}
	active := s.live.HydrationJobs(ids)
	for _, child := range children {
		switch active[child.ID].State {
		case acp.StateRunning, acp.StateStarting:
			titles = append(titles, child.Title)
		}
	}
	return titles, nil
}

func (s *Service) Load(ctx context.Context, ref string) (View, error) {
	records, err := s.store.LoadSessionOverview(ctx, ref)
	if err != nil {
		return View{}, err
	}
	ids := make([]string, len(records.Threads)+1)
	ids[len(records.Threads)] = records.SessionID
	for i := range records.Threads {
		ids[i] = records.Threads[i].ID
	}
	active := s.live.HydrationJobs(ids)
	view := View{Threads: make([]Thread, 0, len(records.Threads))}
	for _, record := range records.Threads {
		view.Threads = append(view.Threads, threadView(record, active[record.ID]))
	}
	view.Subagents = subagentViews(records.SubagentEvents)
	view.AgentEvents = sessionevents.CompactTranscript(records.AgentEvents)
	view.PluginViews = sessionevents.LatestPluginViews(records.PresentationEvents)
	for i, saved := range view.PluginViews {
		if saved.Reference == "" {
			continue
		}
		html, err := s.plugins.View(saved.Reference)
		if errors.Is(err, plugins.ErrNotFound) {
			continue
		}
		if err != nil {
			html = ""
		}
		view.PluginViews[i].WidgetCode = html
	}
	if active[records.SessionID].ID == "" {
		for i := range view.AgentEvents {
			if task := view.AgentEvents[i].AgentTask; task != nil && (task.State == "running" || task.State == "paused") {
				copy := *task
				copy.ConnectionLost = true
				view.AgentEvents[i].AgentTask = &copy
			}
		}
	}
	return view, nil
}

func threadView(session storage.OverviewThread, active acp.HydrationView) Thread {
	view := Thread{
		ID: session.ID, Slug: session.Slug, Title: session.Title, Model: session.Model,
		ReasoningEffort: session.ReasoningEffort, State: acp.StateIdle,
		Archived: session.Archived, UpdatedAt: session.UpdatedAt,
	}
	view.Agent = acp.CanonicalAgentName(session.ACPAgent)
	if session.Status == storage.StatusError {
		view.State = acp.StateFailed
		return view
	}
	if active.ID == "" {
		return view
	}
	view.Agent = acp.CanonicalAgentName(first(active.ACPAgent, view.Agent))
	view.Model = first(session.Model, active.Model)
	view.ReasoningEffort = first(session.ReasoningEffort, active.ReasoningEffort)
	view.State = active.State
	view.TurnStartedAt = active.TurnStartedAt
	view.LastEventAt = active.LastEventAt
	if active.UpdatedAt.After(view.UpdatedAt) {
		view.UpdatedAt = active.UpdatedAt
	}
	return view
}

func subagentViews(events []sessionevents.Event) []Subagent {
	byKey := make(map[string]Subagent)
	for _, event := range events {
		if event.ProviderSubagent == nil || event.ProviderSubagent.ID == "" {
			continue
		}
		key := event.ProjectionKey
		if key == "" {
			key = sessionevents.ProviderSubagentProjectionKey("", *event.ProviderSubagent)
		}
		if key == "" {
			continue
		}
		next := *event.ProviderSubagent
		updatedAt := event.At
		if previous, ok := byKey[key]; ok {
			next = sessionevents.MergeProviderSubagentEvent(previous.ProviderSubagentEvent, next)
			if previous.UpdatedAt.After(updatedAt) {
				updatedAt = previous.UpdatedAt
			}
		}
		byKey[key] = Subagent{
			ProviderSubagentEvent: next, Seq: event.Seq, Key: key, UpdatedAt: updatedAt,
		}
	}
	out := make([]Subagent, 0, len(byKey))
	for _, subagent := range byKey {
		out = append(out, subagent)
	}
	sort.Slice(out, func(i, j int) bool {
		if ended := out[j].Status.Ended(); out[i].Status.Ended() != ended {
			return ended
		}
		return out[i].UpdatedAt.After(out[j].UpdatedAt)
	})
	return out
}

func first(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}
