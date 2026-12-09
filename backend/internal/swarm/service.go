package swarm

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

const (
	Coordinator    = "coordinator"
	recentMessages = 100
)

type Sessions interface {
	LoadSession(string) (storage.Session, error)
}

type Runtime interface {
	CreateWorker(context.Context, storage.Session, Worker) (storage.Session, error)
	Activity(string) Activity
	Kill(context.Context, string, bool) error
	DiscardWorker(context.Context, string, bool) error
	SetModel(context.Context, string, ModelChoice) error
	SetNextModel(context.Context, string, ModelChoice) error
}

type Activity struct {
	State    wire.MemberState
	Wakeable bool
	Queued   bool
}

type ModelChoice struct {
	Agent         string `json:"agent,omitempty"`
	Model         string `json:"model,omitempty"`
	ModelProvider string `json:"model_provider,omitempty"`
	Thinking      string `json:"thinking,omitempty"`
}

type Worker struct {
	Name      string
	Workspace string
	ModelChoice
}

type Service struct {
	store    storage.SwarmStore
	sessions Sessions
	history  *threads.Service
	runtime  Runtime
	events   *sessionevents.Bus
	locks    *sessionlock.Locks
	log      *log.Logger
}

func New(store storage.SwarmStore, sessions Sessions, history *threads.Service, runtime Runtime, events *sessionevents.Bus, logger *log.Logger) *Service {
	return &Service{store: store, sessions: sessions, history: history, runtime: runtime, events: events, locks: sessionlock.New(), log: logger.WithPrefix("swarm")}
}

func (s *Service) Overview(ctx context.Context, thread string, before int64) (wire.SwarmOverview, error) {
	board, err := s.store.SwarmBoard(ctx, thread)
	if err != nil {
		return wire.SwarmOverview{}, err
	}
	through := board.HeadSeq
	if before > 0 {
		through = min(through, before-1)
	}
	messages, err := s.store.SwarmPage(ctx, board.ThreadID, through, recentMessages, true)
	return wire.SwarmOverview{Swarm: board.Swarm, Members: board.Members, Plan: board.Plan, Messages: messages}, err
}

func (s *Service) Title(ctx context.Context, thread, title string) (wire.SwarmOverview, error) {
	title = strings.TrimSpace(title)
	if title == "" || len(title) > 200 {
		return wire.SwarmOverview{}, errors.New("title must be 1–200 bytes")
	}
	err := s.change(ctx, thread, true, func(board *storage.SwarmBoard, actor *wire.SwarmMember, _ time.Time) (storage.SwarmUpdate, error) {
		if actor.Name != Coordinator {
			return storage.SwarmUpdate{}, errors.New("only the coordinator can change the title")
		}
		board.Title = title
		return storage.SwarmUpdate{}, nil
	})
	if err != nil {
		return wire.SwarmOverview{}, err
	}
	return s.Overview(ctx, thread, 0)
}

func (s *Service) Post(ctx context.Context, thread, text string) (wire.SwarmMessage, error) {
	text = strings.TrimSpace(text)
	if text == "" || len(text) > wire.MaxPostBytes {
		return wire.SwarmMessage{}, fmt.Errorf("post must be 1–%d bytes", wire.MaxPostBytes)
	}
	screenshots := s.captureScreenshots(thread, wire.ParseScreenshots(text))
	var message wire.SwarmMessage
	err := s.change(ctx, thread, false, func(board *storage.SwarmBoard, actor *wire.SwarmMember, now time.Time) (storage.SwarmUpdate, error) {
		board.Progress(now)
		message = board.Post(actor.Name, text, now)
		if actor.Name == Coordinator && strings.HasPrefix(strings.ToLower(text), "[done]") && board.Plan != nil {
			plan := *board.Plan
			plan.Done = true
			board.Plan = &plan
		}
		for i := range screenshots {
			screenshots[i].Seq = message.Seq
		}
		return storage.SwarmUpdate{Messages: []wire.SwarmMessage{message}, Screenshots: screenshots}, nil
	})
	return message, err
}

func (s *Service) Plan(ctx context.Context, thread string, plan wire.SwarmPlan) error {
	plan.Goal.Title = strings.TrimSpace(plan.Goal.Title)
	if plan.Goal.Title == "" {
		return errors.New("plan goal title is required")
	}
	for i := range plan.Groups {
		group := &plan.Groups[i]
		group.Title = strings.TrimSpace(group.Title)
		if group.Title == "" || len(group.Tasks) == 0 {
			return errors.New("work groups require a title and at least one task")
		}
		for j := range group.Tasks {
			task := &group.Tasks[j]
			task.Title = strings.TrimSpace(task.Title)
			task.Member = strings.ToLower(strings.TrimSpace(task.Member))
			if task.Title == "" || (task.Member != "" && !wire.ValidName(task.Member)) {
				return errors.New("tasks require a title and an optional member or group name")
			}
		}
	}
	return s.change(ctx, thread, true, func(board *storage.SwarmBoard, actor *wire.SwarmMember, now time.Time) (storage.SwarmUpdate, error) {
		if actor.Name != Coordinator {
			return storage.SwarmUpdate{}, errors.New("only the coordinator can change the plan")
		}
		board.Plan = &plan
		board.Progress(now)
		return storage.SwarmUpdate{}, nil
	})
}

type BoardPage struct {
	HeadSeq  int64               `json:"head_seq"`
	Messages []wire.SwarmMessage `json:"messages"`
}

func (s *Service) Read(ctx context.Context, thread string, after *int64) (BoardPage, error) {
	root, err := s.store.SwarmRoot(ctx, thread)
	if err != nil {
		return BoardPage{}, err
	}
	var updated []wire.SwarmMember
	defer func() { s.notify(updated) }()
	defer s.locks.Lock(root)()
	board, err := s.store.SwarmBoard(ctx, thread)
	if err != nil {
		return BoardPage{}, err
	}
	actor, err := findMember(board, thread)
	if err != nil {
		return BoardPage{}, err
	}
	cursor := actor.LastReadSeq
	if after != nil {
		cursor = *after
	}
	if cursor < 0 || cursor > board.HeadSeq {
		return BoardPage{}, errors.New("after_seq is outside the board")
	}
	messages, err := s.store.SwarmPage(ctx, root, cursor, recentMessages, false)
	page := BoardPage{HeadSeq: board.HeadSeq, Messages: messages}
	if err != nil || len(messages) == 0 || cursor > actor.LastReadSeq {
		return page, err
	}
	last := messages[len(messages)-1].Seq
	if last <= actor.LastReadSeq {
		return page, nil
	}
	updated, err = s.update(ctx, boardTarget{id: root}, thread, func(_ *storage.SwarmBoard, actor *wire.SwarmMember, _ time.Time) (storage.SwarmUpdate, error) {
		actor.LastReadSeq = last
		return storage.SwarmUpdate{}, nil
	})
	return page, err
}

func (s *Service) Wait(ctx context.Context, thread string) (bool, error) {
	board, err := s.store.SwarmBoard(ctx, thread)
	if err != nil {
		return false, err
	}
	actor, err := findMember(board, thread)
	if err != nil {
		return false, err
	}
	return actor.PendingSeq <= actor.LastReadSeq, nil
}

type mutation func(*storage.SwarmBoard, *wire.SwarmMember, time.Time) (storage.SwarmUpdate, error)

type boardTarget struct {
	id             string
	title          string
	authorizedTurn time.Time
}

func (s *Service) change(ctx context.Context, thread string, create bool, mutate mutation) error {
	target, err := s.target(ctx, thread, create)
	if err != nil {
		return err
	}
	unlock := s.locks.Lock(target.id)
	members, err := s.update(ctx, target, thread, mutate)
	unlock()
	s.notify(members)
	return err
}

func (s *Service) target(ctx context.Context, thread string, create bool) (boardTarget, error) {
	root, err := s.store.SwarmRoot(ctx, thread)
	if !create || !errors.Is(err, storage.ErrSwarmNotFound) {
		return boardTarget{id: root}, err
	}
	session, err := s.sessions.LoadSession(thread)
	if err != nil {
		return boardTarget{}, err
	}
	if session.Runtime != storage.RuntimeACP || session.RuntimeRef == nil || session.Archived ||
		storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID ||
		session.SourceType == storage.SourceCloudLocalExec || session.SourceType == storage.SourceSwarmWorker {
		return boardTarget{}, errors.New("swarm requires a local agent thread")
	}
	if !session.Turn.CanStartSwarm() {
		return boardTarget{}, storage.ErrSwarmOptIn
	}
	return boardTarget{id: session.ID, title: cmp.Or(session.Title, "Swarm"), authorizedTurn: session.Turn.StartedAt}, nil
}

func (s *Service) update(ctx context.Context, target boardTarget, thread string, mutate mutation) ([]wire.SwarmMember, error) {
	now := time.Now().UTC()
	var coordinator wire.SwarmMember
	if !target.authorizedTurn.IsZero() {
		coordinator = wire.SwarmMember{ThreadID: target.id, Name: Coordinator}
		coordinator.SetState(s.runtime.Activity(target.id).State, now)
	}
	return s.store.UpdateSwarm(ctx, target.id, target.authorizedTurn, func(board *storage.SwarmBoard) (storage.SwarmUpdate, error) {
		if len(board.Members) == 0 && !target.authorizedTurn.IsZero() {
			board.Title = target.title
			board.Members = append(board.Members, coordinator)
			board.Progress(now)
		}
		actor, err := findMember(*board, thread)
		if err != nil {
			return storage.SwarmUpdate{}, err
		}
		return mutate(board, actor, now)
	})
}

func (s *Service) notify(members []wire.SwarmMember) {
	for _, member := range members {
		s.events.Publish(sessionevents.Event{Type: wire.EventUpdated, SessionID: member.ThreadID})
	}
}

func findMember(board storage.SwarmBoard, thread string) (*wire.SwarmMember, error) {
	i := slices.IndexFunc(board.Members, func(m wire.SwarmMember) bool { return m.ThreadID == thread })
	if i < 0 {
		return nil, storage.ErrSwarmNotFound
	}
	if board.Members[i].State == wire.Killed {
		return nil, fmt.Errorf("swarm member %q is killed", board.Members[i].Name)
	}
	return &board.Members[i], nil
}
