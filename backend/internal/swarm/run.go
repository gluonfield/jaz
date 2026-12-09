package swarm

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

const stallDelay = 3 * time.Minute
const watchdogName = "watchdog"

var errBoardBusy = errors.New("swarm board is busy")

func (s *Service) Run(ctx context.Context, drain func(string)) {
	subscribe := func() <-chan sessionevents.Event {
		return s.events.Subscribe(ctx, "", wire.EventUpdated, sessionevents.TypeSession, sessionevents.TypeTurnFinished, sessionevents.TypeQueueUpdated)
	}
	updates := subscribe()
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	retry := time.NewTimer(time.Hour)
	retry.Stop()
	defer retry.Stop()
	var retryAt <-chan time.Time
	dirty := map[string]struct{}{}
	reconcile := func(root string) {
		err := s.reconcile(ctx, root, time.Now().UTC(), drain)
		if errors.Is(err, errBoardBusy) {
			dirty[root] = struct{}{}
			if retryAt == nil {
				retry.Reset(25 * time.Millisecond)
				retryAt = retry.C
			}
			return
		}
		delete(dirty, root)
		if err != nil && !errors.Is(err, storage.ErrSwarmNotFound) && ctx.Err() == nil {
			s.log.Warn("reconcile board", "thread", root, "error", err)
		}
	}
	sweep := func() {
		roots, err := s.store.SwarmRoots(ctx)
		if err != nil && ctx.Err() == nil {
			s.log.Warn("list boards", "error", err)
		}
		for _, root := range roots {
			reconcile(root)
		}
	}
	sweep()
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			sweep()
		case <-retryAt:
			retryAt = nil
			for root := range dirty {
				reconcile(root)
			}
		case event, ok := <-updates:
			if !ok {
				if ctx.Err() != nil {
					return
				}
				updates = subscribe()
				sweep()
				continue
			}
			root, err := s.store.SwarmRoot(ctx, event.SessionID)
			if err == nil && (event.Type != wire.EventUpdated || event.SessionID == root) {
				reconcile(root)
			}
		}
	}
}

func (s *Service) reconcile(ctx context.Context, root string, now time.Time, drain func(string)) error {
	unlock, ok := s.locks.TryLock(root)
	if !ok {
		return errBoardBusy
	}
	members, ready, err := s.reconcileBoard(ctx, root, now)
	unlock()
	if err != nil {
		return err
	}
	s.notify(members)
	for _, thread := range ready {
		drain(thread)
	}
	return nil
}

func (s *Service) reconcileBoard(ctx context.Context, root string, now time.Time) ([]wire.SwarmMember, []string, error) {
	current, err := s.store.SwarmBoard(ctx, root)
	if err != nil {
		return nil, nil, err
	}
	states := make(map[string]Activity, len(current.Members))
	var ready []string
	for _, member := range current.Members {
		if member.State == wire.Killed {
			continue
		}
		activity := s.runtime.Activity(member.ThreadID)
		states[member.ThreadID] = activity
		if activity.Queued {
			ready = append(ready, member.ThreadID)
		}
	}
	members, err := s.store.UpdateSwarm(ctx, root, time.Time{}, func(board *storage.SwarmBoard) (storage.SwarmUpdate, error) {
		var update storage.SwarmUpdate
		active := *board
		active.Members = nil
		for i := range board.Members {
			member := &board.Members[i]
			if activity, ok := states[member.ThreadID]; ok {
				member.SetState(activity.State, now)
				if activity.Wakeable {
					active.Members = append(active.Members, *member)
				}
			}
		}
		if states[root].Wakeable && active.Stall(now, stallDelay) {
			board.Alerted = true
			message := board.Address(watchdogName, Coordinator, fmt.Sprintf("All members have been idle with an unfinished plan through board #%d. Review the plan and recent replies, then unblock work, finish the plan, or ask for what is missing.", board.HeadSeq), now)
			update.Messages = append(update.Messages, message)
		}
		for i := range board.Members {
			member := &board.Members[i]
			if seq, pending := member.PendingWake(); pending && states[member.ThreadID].Wakeable {
				member.LastNudgedSeq = seq
				member.SetState(wire.Working, now)
				update.Wakes = append(update.Wakes, storage.SwarmWake{ThreadID: member.ThreadID, Prompt: wakePrompt(*member, seq)})
				ready = append(ready, member.ThreadID)
			}
		}
		return update, nil
	})
	return members, ready, err
}

func wakePrompt(member wire.SwarmMember, seq int64) string {
	return fmt.Sprintf("Swarm board update for @%s through #%d. Call swarm with action read for new posts. Use action post to report results or @mention peers directly. When you have no more work, use action wait to park. The board is shared with the swarm.", member.Name, seq)
}
