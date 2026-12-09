package swarm

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

type AddInput struct {
	Name      string   `json:"name,omitempty"`
	Brief     string   `json:"brief,omitempty"`
	Workspace string   `json:"workspace,omitempty"`
	Fork      string   `json:"fork,omitempty"`
	Tasks     []string `json:"tasks,omitempty"`
	N         int      `json:"n,omitempty"`
	ModelChoice
}

type workerAssignment struct {
	name  string
	brief string
}

func (s *Service) Add(ctx context.Context, thread string, input AddInput) ([]wire.SwarmMember, error) {
	input.Name = strings.ToLower(strings.TrimSpace(input.Name))
	input.Brief = strings.TrimSpace(input.Brief)
	input.Workspace = strings.TrimSpace(input.Workspace)
	if input.Workspace == "share" {
		input.Workspace = "branch"
	}
	input.Fork = strings.ToLower(strings.TrimSpace(input.Fork))
	assignments, err := workerAssignments(input)
	if err != nil {
		return nil, err
	}
	target, err := s.target(ctx, thread, true)
	if err != nil {
		return nil, err
	}
	var updated []wire.SwarmMember
	defer func() { s.notify(updated) }()
	defer s.locks.Lock(target.id)()
	board, err := s.store.SwarmBoard(ctx, target.id)
	if err != nil && !errors.Is(err, storage.ErrSwarmNotFound) {
		return nil, err
	}
	if err == nil {
		if _, err := findMember(board, thread); err != nil {
			return nil, err
		}
	}
	if err := checkWorkerSlots(board.Members, assignments); err != nil {
		return nil, err
	}
	caller, err := s.sessions.LoadSession(thread)
	if err != nil {
		return nil, err
	}
	seed, err := s.forkContext(ctx, board, target.id, input.Fork)
	if err != nil {
		return nil, err
	}

	members := make([]wire.SwarmMember, 0, len(assignments))
	managed := input.Workspace == "branch"
	rollback := func(cause error) ([]wire.SwarmMember, error) {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		for _, member := range members {
			cause = errors.Join(cause, s.runtime.DiscardWorker(cleanup, member.ThreadID, managed))
		}
		return nil, cause
	}
	for _, assignment := range assignments {
		session, err := s.runtime.CreateWorker(ctx, caller, Worker{Name: assignment.name, Workspace: input.Workspace, ModelChoice: input.ModelChoice})
		if err != nil {
			return rollback(err)
		}
		members = append(members, wire.SwarmMember{
			ThreadID: session.ID, Name: assignment.name, ParentID: thread, Agent: session.RuntimeRef.Agent, Model: session.Model, State: wire.Working,
		})
	}
	updated, err = s.update(ctx, target, thread, func(board *storage.SwarmBoard, actor *wire.SwarmMember, now time.Time) (storage.SwarmUpdate, error) {
		if err := checkWorkerSlots(board.Members, assignments); err != nil {
			return storage.SwarmUpdate{}, err
		}
		author := actor.Name
		var changes storage.SwarmUpdate
		head := board.HeadSeq
		for i, member := range members {
			brief := assignments[i].brief
			member.LastReadSeq = head
			board.Members = append(board.Members, member)
			board.ManagedCheckouts[member.ThreadID] = managed
			message := board.Address(author, member.Name, brief, now)
			member.LastNudgedSeq = message.Seq
			member.PendingSeq = message.Seq
			board.Members[len(board.Members)-1].Cursor = member.Cursor
			members[i] = member
			changes.Messages = append(changes.Messages, message)
			changes.Wakes = append(changes.Wakes, storage.SwarmWake{ThreadID: member.ThreadID, Prompt: wakePrompt(member, message.Seq) + "\n\nAssignment:\n" + brief + seed})
		}
		board.Progress(now)
		return changes, nil
	})
	if err != nil {
		return rollback(err)
	}
	return members, nil
}

func checkWorkerSlots(members []wire.SwarmMember, assignments []workerAssignment) error {
	if max(1, len(members))+len(assignments) > wire.MaxMembers {
		return fmt.Errorf("swarm is limited to %d members", wire.MaxMembers)
	}
	for _, assignment := range assignments {
		if slices.ContainsFunc(members, func(member wire.SwarmMember) bool { return member.Name == assignment.name }) {
			return fmt.Errorf("worker name %q is unavailable", assignment.name)
		}
	}
	return nil
}

func workerAssignments(in AddInput) ([]workerAssignment, error) {
	switch in.Workspace {
	case "", "inherit", "branch":
	default:
		return nil, errors.New("workspace must be inherit or branch")
	}
	if !wire.ValidName(in.Name) || in.Name == Coordinator || in.Name == watchdogName {
		return nil, errors.New("use a worker name of up to 48 letters, digits, hyphens or underscores")
	}
	if in.N < 0 || in.N > 16 || len(in.Tasks) > 16 || (in.N != 0 && len(in.Tasks) > 0) {
		return nil, errors.New("provide either tasks or n for up to 16 workers")
	}
	assignments := make([]workerAssignment, max(1, in.N, len(in.Tasks)))
	for i := range assignments {
		name := in.Name
		if len(assignments) > 1 {
			name += "-" + strconv.Itoa(i+1)
		}
		if !wire.ValidName(name) {
			return nil, fmt.Errorf("worker name %q is unavailable", name)
		}
		brief := in.Brief
		switch {
		case len(in.Tasks) > 0:
			task := strings.TrimSpace(in.Tasks[i])
			if task == "" {
				return nil, errors.New("task slices must be nonempty")
			}
			brief = strings.TrimSpace(brief + "\n\nTask slice: " + task)
		case in.N > 1:
			if brief == "" {
				return nil, errors.New("brief is required for n workers")
			}
			brief += fmt.Sprintf("\n\nShard %d of %d. For an ordered list, take zero-based item indices where index %% %d = %d.", i+1, in.N, in.N, i)
		}
		if brief == "" || len(brief) > wire.MaxPostBytes {
			return nil, fmt.Errorf("each assignment must be 1–%d bytes", wire.MaxPostBytes)
		}
		assignments[i] = workerAssignment{name: name, brief: brief}
	}
	return assignments, nil
}

func (s *Service) forkContext(ctx context.Context, board storage.SwarmBoard, root, name string) (string, error) {
	if name == "" {
		return "", nil
	}
	source := root
	if name != Coordinator {
		i := slices.IndexFunc(board.Members, func(member wire.SwarmMember) bool { return member.Name == name })
		if i < 0 {
			return "", fmt.Errorf("unknown fork member %q", name)
		}
		source = board.Members[i].ThreadID
	}
	history, err := s.history.Context(ctx, threads.ContextRequest{Session: source, Limit: 32, IncludeTools: threads.IncludeToolsNone, MaxTextChars: 4000})
	if err != nil {
		return "", err
	}
	var lines []string
	const maxForkBytes = 64 << 10
	remaining := maxForkBytes
	for i := len(history.Messages) - 1; i >= 0; i-- {
		record := history.Messages[i]
		line := record.Role + ": " + record.Text
		if len(line) > remaining {
			break
		}
		lines = append(lines, line)
		remaining -= len(line)
	}
	slices.Reverse(lines)
	if len(lines) == 0 {
		return "", nil
	}
	return "\n\nConversation excerpt from @" + name + " (background for the assignment):\n" + strings.Join(lines, "\n\n"), nil
}

func (s *Service) Kill(ctx context.Context, thread, name string) error {
	var targets []wire.SwarmMember
	var managed map[string]bool
	err := s.withWorkers(ctx, thread, name, true, func(board storage.SwarmBoard, members []wire.SwarmMember) ([]wire.SwarmMember, error) {
		targets, managed = members, board.ManagedCheckouts
		return s.update(ctx, boardTarget{id: board.ThreadID}, thread, func(board *storage.SwarmBoard, _ *wire.SwarmMember, now time.Time) (storage.SwarmUpdate, error) {
			for i := range board.Members {
				target := &board.Members[i]
				if target.State != wire.Killed && slices.ContainsFunc(members, func(member wire.SwarmMember) bool { return member.ThreadID == target.ThreadID }) {
					target.SetState(wire.Killed, now)
					board.Progress(now)
				}
			}
			return storage.SwarmUpdate{}, nil
		})
	})
	if err != nil {
		return err
	}
	for _, member := range targets {
		err = errors.Join(err, s.runtime.Kill(ctx, member.ThreadID, managed[member.ThreadID]))
	}
	return err
}

func (s *Service) Model(ctx context.Context, thread, name string, choice ModelChoice) error {
	if strings.TrimSpace(choice.Model) == "" {
		return errors.New("model is required")
	}
	return s.withWorkers(ctx, thread, name, false, func(board storage.SwarmBoard, members []wire.SwarmMember) ([]wire.SwarmMember, error) {
		member := members[0]
		state := s.runtime.Activity(member.ThreadID).State
		setModel := s.runtime.SetModel
		if member.ThreadID == thread && state == wire.Working {
			setModel = s.runtime.SetNextModel
		} else if state != wire.Waiting {
			return nil, fmt.Errorf("worker %q must be waiting to change models", member.Name)
		}
		if err := setModel(ctx, member.ThreadID, choice); err != nil {
			return nil, err
		}
		board, err := s.store.SwarmBoard(ctx, board.ThreadID)
		return board.Members, err
	})
}

func (s *Service) withWorkers(ctx context.Context, thread, name string, killing bool, fn func(storage.SwarmBoard, []wire.SwarmMember) ([]wire.SwarmMember, error)) error {
	name = strings.ToLower(strings.TrimSpace(name))
	if (killing || name != "") && !wire.ValidName(name) {
		return errors.New("worker name is required")
	}
	root, err := s.store.SwarmRoot(ctx, thread)
	if err != nil {
		return err
	}
	var updated []wire.SwarmMember
	defer func() { s.notify(updated) }()
	defer s.locks.Lock(root)()
	board, err := s.store.SwarmBoard(ctx, root)
	if err != nil {
		return err
	}
	actor, err := findMember(board, thread)
	if err != nil {
		return err
	}
	if !killing && (name == "" || name == actor.Name) {
		updated, err = fn(board, []wire.SwarmMember{*actor})
		return err
	}
	var targets []wire.SwarmMember
	for _, member := range board.Members {
		if member.Name != name && !(killing && wire.GroupMember(member.Name, name)) {
			continue
		}
		if member.ThreadID == root || (thread != root && member.ParentID != thread) {
			return fmt.Errorf("not permitted to manage worker %q", member.Name)
		}
		if member.State != wire.Killed || killing {
			targets = append(targets, member)
		}
	}
	if len(targets) == 0 {
		return fmt.Errorf("unknown worker %q", name)
	}
	updated, err = fn(board, targets)
	return err
}
