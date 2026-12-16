package bots

import (
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// ActivityTracker belongs to one event stream. A worker can change a task
// without changing any field on the bot that owns it.
type ActivityTracker map[string]activityState

type activityState struct {
	status, title, parent        string
	started, completed           time.Time
	queued, archived, background bool
}

func TrackActivity(bots []Bot) ActivityTracker {
	seen := ActivityTracker{}
	for _, bot := range bots {
		seen[bot.ID] = activityState{status: bot.Status, completed: bot.CompletedAt}
	}
	return seen
}

func (seen ActivityTracker) changed(thread storage.Session, event sessionevents.Event) bool {
	state := activityState{status: thread.Status, completed: thread.CompletedAt}
	if thread.SourceType == storage.SourceBotWorker {
		state.title = thread.Title
		state.parent = thread.ParentID
		state.archived = thread.Archived
		state.background = thread.BackgroundWork
		state.queued = len(thread.QueuedMessages) > 0
		if thread.Turn != nil {
			state.started = thread.Turn.StartedAt
		}
	}
	prev, known := seen[thread.ID]
	seen[thread.ID] = state
	if !known || prev != state {
		return true
	}
	switch event.Type {
	case sessionevents.TypeBotTasks, sessionevents.TypeRoomMessage, "permission_request", "permission_response":
		return true
	case sessionevents.TypeBotActivity:
		return event.BotActivity != nil && (event.BotActivity.Kind == "message_sent" || event.BotActivity.Kind == "routine")
	}
	return false
}

// ChangedBots includes a worker's owner and the room a group member works in.
func (s *Service) ChangedBots(event sessionevents.Event, seen ActivityTracker) ([]string, bool) {
	thread, err := s.store.LoadSession(event.SessionID)
	if err != nil {
		return nil, false
	}
	id := thread.Owner()
	record, err := s.store.LoadBot(id)
	if err != nil || normalizeWorkspaceID(record.WorkspaceID) != s.ActiveWorkspaceID() {
		return nil, false
	}
	refresh := seen.changed(thread, event)
	if !refresh && thread.SourceType == storage.SourceBotWorker {
		return nil, false
	}
	ids := []string{id}
	if thread.SourceType == storage.SourceBotMember {
		if membership, err := s.store.LoadMembershipByThread(thread.ID); err == nil {
			ids = append(ids, membership.GroupID)
		}
	}
	return ids, refresh
}
