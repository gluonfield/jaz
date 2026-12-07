package swarm

import (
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
	maxPost        = 32 << 10
)

type Sessions interface {
	LoadSession(string) (storage.Session, error)
}

type Runtime interface {
	CreateWorker(context.Context, storage.Session, Worker) (storage.Session, error)
	Activity(string) Activity
	Park(string)
	Kill(context.Context, string, bool) error
	DiscardWorker(context.Context, string, bool) error
	SetModel(context.Context, string, ModelChoice) error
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
	dirty    chan struct{}
	log      *log.Logger
}

func New(store storage.SwarmStore, sessions Sessions, history *threads.Service, runtime Runtime, events *sessionevents.Bus, logger *log.Logger) *Service {
	return &Service{store: store, sessions: sessions, history: history, runtime: runtime, events: events, locks: sessionlock.New(), dirty: make(chan struct{}, 1), log: logger.WithPrefix("swarm")}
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
	if text == "" || len(text) > maxPost {
		return wire.SwarmMessage{}, errors.New("post must be 1–32768 bytes")
	}
	screenshots := s.captureScreenshots(thread, wire.ParseScreenshots(text))
	var message wire.SwarmMessage
	err := s.change(ctx, thread, false, func(board *storage.SwarmBoard, actor *wire.SwarmMember, now time.Time) (storage.SwarmUpdate, error) {
		board.Progress(now)
		message = board.Post(actor.Name, text, now)
		if actor.Name == Coordinator && strings.HasPrefix(strings.ToLower(text), "[done]") && board.Plan != nil {
			board.Plan.Done = true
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
	var page BoardPage
	err := s.change(ctx, thread, false, func(board *storage.SwarmBoard, actor *wire.SwarmMember, _ time.Time) (storage.SwarmUpdate, error) {
		cursor := actor.LastReadSeq
		if after != nil {
			cursor = *after
		}
		if cursor < 0 || cursor > board.HeadSeq {
			return storage.SwarmUpdate{}, errors.New("after_seq is outside the board")
		}
		var err error
		page.HeadSeq = board.HeadSeq
		page.Messages, err = s.store.SwarmPage(ctx, board.ThreadID, cursor, recentMessages, false)
		if err == nil && len(page.Messages) > 0 && cursor <= actor.LastReadSeq {
			actor.LastReadSeq = max(actor.LastReadSeq, page.Messages[len(page.Messages)-1].Seq)
		}
		return storage.SwarmUpdate{}, err
	})
	return page, err
}

func (s *Service) Wait(ctx context.Context, thread string) (bool, error) {
	root, err := s.root(ctx, thread, false)
	if err != nil {
		return false, err
	}
	defer s.locks.Lock(root)()

	board, err := s.store.SwarmBoard(ctx, thread)
	if err != nil {
		return false, err
	}
	actor, err := findMember(board, thread)
	if err != nil {
		return false, err
	}
	if actor.PendingSeq > actor.LastReadSeq {
		return false, nil
	}
	s.runtime.Park(thread)
	return true, nil
}

type mutation func(*storage.SwarmBoard, *wire.SwarmMember, time.Time) (storage.SwarmUpdate, error)

func (s *Service) change(ctx context.Context, thread string, create bool, mutate mutation) error {
	root, err := s.root(ctx, thread, create)
	if err != nil {
		return err
	}
	defer s.locks.Lock(root)()
	return s.update(ctx, root, thread, create, mutate)
}

func (s *Service) root(ctx context.Context, thread string, create bool) (string, error) {
	root, err := s.store.SwarmRoot(ctx, thread)
	if !create || !errors.Is(err, storage.ErrSwarmNotFound) {
		return root, err
	}
	session, err := s.sessions.LoadSession(thread)
	if err != nil {
		return "", err
	}
	if session.Runtime != storage.RuntimeACP || session.RuntimeRef == nil || session.Archived ||
		storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID || session.SourceType == storage.SourceCloudLocalExec {
		return "", errors.New("swarm requires a local agent thread")
	}
	return session.ID, nil
}

func (s *Service) update(ctx context.Context, root, thread string, create bool, mutate mutation) error {
	now := time.Now().UTC()
	err := s.store.UpdateSwarm(ctx, root, create, func(board *storage.SwarmBoard) (storage.SwarmUpdate, error) {
		if len(board.Members) == 0 && create {
			session, err := s.sessions.LoadSession(root)
			if err != nil {
				return storage.SwarmUpdate{}, err
			}
			board.Title = session.Title
			if board.Title == "" {
				board.Title = "Swarm"
			}
			board.Members = append(board.Members, wire.SwarmMember{ThreadID: root, Name: Coordinator, State: wire.Waiting})
			board.SetMemberState(root, s.runtime.Activity(root).State, now)
			board.Progress(now)
		}
		actor, err := findMember(*board, thread)
		if err != nil {
			return storage.SwarmUpdate{}, err
		}
		return mutate(board, actor, now)
	})
	if err == nil {
		s.changed(ctx, root)
		select {
		case s.dirty <- struct{}{}:
		default:
		}
	}
	return err
}

func (s *Service) changed(ctx context.Context, root string) {
	board, err := s.store.SwarmBoard(ctx, root)
	if err != nil {
		return
	}
	for _, member := range board.Members {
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
