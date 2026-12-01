package projectoverview

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/wins/jaz/backend/internal/bots"
	"github.com/wins/jaz/backend/internal/loops"
	"github.com/wins/jaz/backend/internal/projects"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
)

const (
	artifactsLimit = 50
	filesLimit     = 100
	previewRunes   = 140
)

// Store reads the threads an overview shows and what their agents did.
type Store interface {
	ListSessions(storage.SessionFilter) ([]storage.Session, error)
	LoadLatestACPTurn(ctx context.Context, id string) ([]sessionevents.Event, error)
	LoadArtifacts(ctx context.Context, threadIDs []string, limit int) ([]sessionevents.Event, error)
}

type Bots interface {
	Load(id string) (bots.Bot, error)
}

type Routines interface {
	ListForWorkspace(workspaceID string) ([]loops.Loop, error)
}

type Apps interface {
	ListApps(ctx context.Context, filter storage.AppListFilter) ([]storage.App, error)
}

// Live tells what a running thread's agent is doing now.
type Live interface {
	Thinking(sessionID string) bool
	AwaitsAnswer(sessionID string) bool
}

type Service struct {
	Projects *projects.Service
	Store    Store
	Bots     Bots
	Routines Routines
	Apps     Apps
	Live     Live
	Events   *sessionevents.Bus
}

func (s *Service) Get(ctx context.Context, id string) (Overview, error) {
	p, err := s.Projects.Get(id)
	if err != nil {
		return Overview{}, err
	}
	canvas, err := s.Projects.Canvas(id)
	if err != nil {
		return Overview{}, err
	}
	sessions, err := s.members(p)
	if err != nil {
		return Overview{}, err
	}
	out := Overview{Project: projects.ViewOf(p), StatusCanvas: canvas}
	nodes := make([]Thread, 0, len(sessions))
	ids := make([]string, 0, len(sessions))
	for _, session := range sessions {
		node, err := s.thread(ctx, session)
		if err != nil {
			return Overview{}, err
		}
		out.Counts.add(node.OverviewState)
		nodes = append(nodes, node)
		ids = append(ids, session.ID)
	}
	out.Threads = tree(nodes)
	if out.Coordinator, err = s.coordinator(ctx, p.CoordinatorBotID); err != nil {
		return Overview{}, err
	}
	if out.Routines, err = s.routines(p); err != nil {
		return Overview{}, err
	}
	for _, routine := range out.Routines {
		if routine.EffectiveStatus == loops.StatusActive {
			out.Counts.ActiveRoutines++
		}
	}
	out.Counts.Routines = len(out.Routines)
	if out.Artifacts, err = s.artifacts(ctx, id, ids); err != nil {
		return Overview{}, err
	}
	out.Counts.Artifacts = len(out.Artifacts)
	files, total, err := s.Projects.RecentFiles(id, filesLimit)
	if err != nil {
		return Overview{}, err
	}
	out.Files = make([]File, len(files))
	for i, file := range files {
		out.Files[i] = File{Node: file}
	}
	out.Counts.Files = total
	return out, nil
}

// members lists the project's threads, newest attention first: those filed
// in it, their children, and the work of the bot that coordinates it, but
// not the coordinator's own thread.
func (s *Service) members(p projects.Project) ([]storage.Session, error) {
	var all []storage.Session
	for _, archived := range []bool{false, true} {
		sessions, err := s.Store.ListSessions(storage.SessionFilter{
			WorkspaceID:     storage.LocalWorkspaceID,
			IncludeChildren: true,
			IncludeSourced:  true,
			Archived:        archived,
		})
		if err != nil {
			return nil, err
		}
		all = append(all, sessions...)
	}
	spaces := make(map[string]string, len(all))
	for _, session := range all {
		spaces[session.ID] = session.SpaceID
	}
	coordinator := p.CoordinatorBotID
	var out []storage.Session
	for _, session := range all {
		in := session.SpaceID == p.ID ||
			session.SpaceID == "" && session.ParentID != "" && spaces[session.ParentID] == p.ID ||
			session.SpaceID == "" && coordinator != "" && (session.SourceType == storage.SourceBotWorker || session.SourceType == storage.SourceLoopRun) && session.Owner() == coordinator
		if in && session.ID != coordinator {
			out = append(out, session)
		}
	}
	slices.SortStableFunc(out, func(a, b storage.Session) int {
		return cmp.Or(attention(b).Compare(attention(a)), strings.Compare(a.ID, b.ID))
	})
	return out, nil
}

func (s *Service) thread(ctx context.Context, session storage.Session) (Thread, error) {
	events, err := s.Store.LoadLatestACPTurn(ctx, session.ID)
	if err != nil {
		return Thread{}, err
	}
	sig := readSignals(events)
	state := status(session.Status)
	node := Thread{
		ID:              session.ID,
		Title:           session.Title,
		Status:          state,
		OverviewState:   overviewState(session, s.Live.AwaitsAnswer(session.ID)),
		ParentThreadID:  session.ParentID,
		SourceType:      session.SourceType,
		SourceID:        session.SourceID,
		OwnerUserID:     session.OwnerUserID,
		Model:           session.Model,
		ReasoningEffort: session.ReasoningEffort,
		Unread:          session.Unread,
		Pinned:          session.Pinned,
		Archived:        session.Archived,
		LatestEventSeq:  sig.seq,
		CreatedAt:       session.CreatedAt,
		UpdatedAt:       session.UpdatedAt,
		LastAttentionAt: attention(session),
		Worker:          worker(state, s.Live.Thinking(session.ID), sig),
		Todo:            sig.todo,
	}
	if session.RuntimeRef != nil {
		node.Agent = session.RuntimeRef.Agent
	}
	if !session.CompletedAt.IsZero() {
		node.CompletedAt = &session.CompletedAt
	}
	return node, nil
}

func (s *Service) coordinator(ctx context.Context, botID string) (*Coordinator, error) {
	if botID == "" {
		return nil, nil
	}
	bot, err := s.Bots.Load(botID)
	if errors.Is(err, storage.ErrBotNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	events, err := s.Store.LoadLatestACPTurn(ctx, botID)
	if err != nil {
		return nil, err
	}
	sig := readSignals(events)
	state := status(bot.Status)
	c := &Coordinator{
		BotID:           bot.ID,
		ThreadID:        bot.ID,
		Name:            bot.Name,
		Avatar:          bot.Avatar,
		Agent:           bot.Agent,
		Model:           bot.Model,
		ReasoningEffort: bot.ReasoningEffort,
		Status:          "idle",
		Thinking:        bot.Thinking,
		Unread:          bot.Unread,
		Preview:         preview(bot.Preview),
		Worker:          worker(state, bot.Thinking, sig),
		Todo:            sig.todo,
		UpdatedAt:       bot.UpdatedAt,
	}
	switch state {
	case "running", "queued":
		c.Status = "running"
	case "failed":
		c.Status = "error"
	}
	return c, nil
}

func (s *Service) routines(p projects.Project) ([]Routine, error) {
	all, err := s.Routines.ListForWorkspace(storage.LocalWorkspaceID)
	if err != nil {
		return nil, err
	}
	out := []Routine{}
	for _, loop := range all {
		if loop.SpaceID != p.ID {
			continue
		}
		effective := loop.Status
		if p.Paused || p.Archived {
			effective = loops.StatusPaused
		}
		running := loop.LastRunStatus == loops.RunStatusStarting || loop.LastRunStatus == loops.RunStatusRunning
		out = append(out, Routine{Loop: loop, EffectiveStatus: effective, Running: running})
	}
	return out, nil
}

// artifacts lists the apps published in the project or from its threads, and
// the artifacts its threads presented, newest first.
func (s *Service) artifacts(ctx context.Context, id string, threadIDs []string) ([]Artifact, error) {
	apps, err := s.Apps.ListApps(ctx, storage.AppListFilter{})
	if err != nil {
		return nil, err
	}
	out := []Artifact{}
	for _, app := range apps {
		inProject := app.SpaceID != nil && *app.SpaceID == id || app.SourceThreadID != "" && slices.Contains(threadIDs, app.SourceThreadID)
		if app.Kind == "board" || !inProject {
			continue
		}
		out = append(out, Artifact{
			ID:           "app:" + app.ID,
			Kind:         "app",
			Title:        app.Title,
			Description:  app.Description,
			ThreadID:     app.SourceThreadID,
			AppID:        app.ID,
			ArtifactType: app.Kind,
			Path:         app.EntryPath,
			Version:      app.CurrentVersion,
			CreatedBy:    app.OwnerUserID,
			CreatedAt:    app.CreatedAt,
			UpdatedAt:    app.UpdatedAt,
		})
	}
	events, err := s.Store.LoadArtifacts(ctx, threadIDs, artifactsLimit)
	if err != nil {
		return nil, err
	}
	replaced := map[string]bool{}
	for _, event := range events {
		shown := event.Artifact
		if shown == nil || !shown.Presented || replaced[event.ProjectionKey] {
			continue
		}
		if event.ProjectionKey != "" {
			replaced[event.ProjectionKey] = true
		}
		var title, kind string
		switch {
		case shown.Artifact != nil:
			title, kind = shown.Artifact.Title, shown.Artifact.ArtifactType
		case shown.Map != nil:
			title, kind = shown.Map.Title, "map"
		}
		if title == "" {
			continue
		}
		out = append(out, Artifact{
			ID:           fmt.Sprintf("inline:%s:%d", event.SessionID, event.Seq),
			Kind:         "inline_artifact",
			Title:        title,
			ThreadID:     event.SessionID,
			ArtifactType: kind,
			CreatedAt:    event.At,
			UpdatedAt:    event.At,
		})
	}
	slices.SortFunc(out, func(a, b Artifact) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), strings.Compare(a.ID, b.ID))
	})
	return out[:min(len(out), artifactsLimit)], nil
}

func (c *Counts) add(state string) {
	c.TotalThreads++
	switch state {
	case StateWorking:
		c.WorkingThreads++
	case StateReadyForReview:
		c.ReadyForReview++
	case StateNeedsAttention:
		c.NeedsAttention++
	case StateResolved:
		c.Resolved++
	default:
		c.IdleThreads++
	}
}

func attention(session storage.Session) time.Time {
	return firstTime(session.LastAttentionAt, session.CreatedAt)
}

func preview(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if runes := []rune(text); len(runes) > previewRunes {
		return string(runes[:previewRunes]) + "…"
	}
	return text
}
