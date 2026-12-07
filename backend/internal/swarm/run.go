package swarm

import (
	"context"
	"fmt"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

const stallDelay = 3 * time.Minute
const watchdogName = "watchdog"

func (s *Service) Run(ctx context.Context, drain func(string)) {
	updates := s.events.Watch(ctx, "", sessionevents.TypeSession, sessionevents.TypeTurnFinished, sessionevents.TypeQueueUpdated)
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for ctx.Err() == nil {
		roots, err := s.store.SwarmRoots(ctx)
		if err != nil && ctx.Err() == nil {
			s.log.Warn("list boards", "error", err)
		}
		for _, root := range roots {
			if err := s.reconcile(ctx, root, time.Now().UTC(), drain); err != nil && ctx.Err() == nil {
				s.log.Warn("reconcile board", "thread", root, "error", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-s.dirty:
		case <-updates:
		case <-tick.C:
		}
	}
}

func (s *Service) reconcile(ctx context.Context, root string, now time.Time, drain func(string)) error {
	unlock, ok := s.locks.TryLock(root)
	if !ok {
		return nil
	}
	defer unlock()
	current, err := s.store.SwarmBoard(ctx, root)
	if err != nil {
		return err
	}
	states := make(map[string]Activity, len(current.Members))
	var ready []string
	for _, member := range current.Members {
		if member.State != wire.Killed {
			states[member.ThreadID] = s.runtime.Activity(member.ThreadID)
			if states[member.ThreadID].Queued {
				ready = append(ready, member.ThreadID)
			}
		}
	}
	var changed bool
	err = s.store.UpdateSwarm(ctx, root, false, func(board *storage.SwarmBoard) (storage.SwarmUpdate, error) {
		var update storage.SwarmUpdate
		for id, activity := range states {
			board.SetMemberState(id, activity.State, now)
		}
		if states[root].Wakeable && board.Stall(now, stallDelay) {
			board.Alerted = true
			message := board.Address(watchdogName, Coordinator, fmt.Sprintf("All members have been idle with an unfinished plan through board #%d. Review the plan and recent replies, then unblock work, finish the plan, or ask for what is missing.", board.HeadSeq), now)
			update.Messages = append(update.Messages, message)
		}
		for i := range board.Members {
			member := &board.Members[i]
			if seq, pending := member.PendingWake(); pending && states[member.ThreadID].Wakeable {
				member.LastNudgedSeq = seq
				board.SetMemberState(member.ThreadID, wire.Working, now)
				update.Wakes = append(update.Wakes, storage.SwarmWake{ThreadID: member.ThreadID, Prompt: wakePrompt(*member, seq)})
				ready = append(ready, member.ThreadID)
			}
			changed = changed || member.State != current.Members[i].State
		}
		changed = changed || len(update.Wakes)+len(update.Messages) > 0
		return update, nil
	})
	if err != nil {
		return err
	}
	if changed {
		s.changed(ctx, root)
	}
	for _, thread := range ready {
		drain(thread)
	}
	return nil
}

func wakePrompt(member wire.SwarmMember, seq int64) string {
	return fmt.Sprintf("Swarm board update for @%s through #%d. Call swarm with action read for new posts. Use action post to report results or @mention peers directly. When you have no more work, use action wait to park. The board is shared with the swarm.", member.Name, seq)
}
