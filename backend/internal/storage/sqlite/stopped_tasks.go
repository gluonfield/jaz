package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/eventdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

func (s *Store) CheckTaskAdmission(id string) error {
	return taskAdmission(context.Background(), botdb.New(s.db), id)
}

func taskAdmission(ctx context.Context, q *botdb.Queries, id string) error {
	stopped, err := q.StoppedTaskOwner(ctx, id)
	if err == nil && stopped {
		return storage.ErrTaskStopped
	}
	return err
}

func queuedTaskAdmission(ctx context.Context, q *botdb.Queries, thread string, message storage.QueuedMessage) error {
	if message.Kind == storage.QueuedMessageKindTaskWake {
		owed, err := hasOwedTasks(ctx, q, thread, time.Now().UnixMilli())
		if err != nil {
			return err
		}
		if !owed {
			return storage.ErrNothingStalled
		}
	}
	return taskSenderAdmission(ctx, q, message)
}

func taskSenderAdmission(ctx context.Context, q *botdb.Queries, message storage.QueuedMessage) error {
	if message.IsInternal() && message.From != "" {
		return taskAdmission(ctx, q, message.From)
	}
	return nil
}

func (s *Store) TransitionCommitment(task storage.Commitment, event sessionevents.Event) (sessionevents.Event, error) {
	if event.SessionID != task.BotID || event.Type != sessionevents.TypeRoomMessage || event.RoomMessage == nil || event.RoomMessage.Speaker != "bot" || strings.TrimSpace(event.RoomMessage.Text) == "" {
		return sessionevents.Event{}, errors.New("stopping or resuming requires an explanation in the bot's chat")
	}
	if task.Status != storage.CommitmentStopped && task.Status != storage.CommitmentPending {
		return sessionevents.Event{}, errors.New("a stopped task resumes only to pending")
	}
	task.Note = event.RoomMessage.Text
	events := []sessionevents.Event{event}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	err := s.appendSessionEventBatch(event.SessionID, nil, &task, events...)
	return events[0], err
}

func transitionCommitment(ctx context.Context, tx *sql.Tx, task storage.Commitment) error {
	q := botdb.New(tx)
	row, err := q.CommitmentActivity(ctx, task.ID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && row.BotID != task.BotID {
		return storage.ErrCommitmentNotOpen
	}
	if err != nil {
		return err
	}
	next, err := taskActivity(row).Transition(task.Status)
	if err != nil {
		return err
	}
	if row.Status == storage.CommitmentWaitingForUser {
		if _, err := resolveTaskQuestion(ctx, tx, task.ID, false); err != nil {
			return err
		}
	}
	patch := storage.Commitment{ID: task.ID, BotID: task.BotID, Note: task.Note}
	if err := writeCommitmentState(ctx, q, patch, next); err != nil {
		return err
	}
	return retireCommitmentQueues(ctx, tx, task.ID, task.BotID, task.Status == storage.CommitmentPending)
}

func retireCommitmentQueues(ctx context.Context, tx *sql.Tx, taskID int64, botID string, includeWorkers bool) error {
	ids := []string{botID}
	if includeWorkers {
		workers, err := botdb.New(tx).CommitmentWorkerIDs(ctx, taskID)
		if err != nil {
			return err
		}
		ids = append(ids, workers...)
	}
	for _, id := range ids {
		if err := retireTaskQueue(ctx, tx, taskID, id, botID); err != nil {
			return err
		}
	}
	return nil
}

// Keep retired instructions as evidence without replaying them to the provider.
func retireTaskQueue(ctx context.Context, tx *sql.Tx, taskID int64, id, botID string) error {
	q := threaddb.New(tx)
	row, err := q.GetSession(ctx, id)
	if err != nil {
		return err
	}
	session, err := sessionFromDB(row)
	if err != nil {
		return err
	}
	var retired []storage.QueuedMessage
	workers, err := botdb.New(tx).CommitmentWorkerIDs(ctx, taskID)
	if err != nil {
		return err
	}
	bot := id == botID
	senders := make(map[string]bool, len(workers))
	for _, worker := range workers {
		senders[worker] = true
	}
	owned := func(message storage.QueuedMessage) bool {
		if bot {
			return message.IsInternal() && senders[message.From]
		}
		if message.From == "" {
			return message.IsInternal() && message.Output.LoopRun() == ""
		}
		return message.From == botID || senders[message.From]
	}
	kept := session.QueuedMessages[:0]
	for _, message := range session.QueuedMessages {
		retire := owned(message)
		if bot && message.Kind == storage.QueuedMessageKindTaskWake {
			owed, err := hasOwedTasks(ctx, botdb.New(tx), id, time.Now().UnixMilli())
			if err != nil {
				return err
			}
			retire = !owed
		}
		if retire {
			retired = append(retired, message)
		} else {
			kept = append(kept, message)
		}
	}
	var pending *storage.QueuedMessage
	var turn *storage.Turn
	if !bot {
		if session.PendingSteer != nil && owned(*session.PendingSteer) {
			pending, session.PendingSteer = session.PendingSteer, nil
		}
		turn, session.Turn = session.Turn, nil
	}
	if len(retired) == 0 && pending == nil && turn == nil {
		return nil
	}
	if err := recordRetiredQueue(ctx, tx, id, retiredQueue{Task: taskID, Messages: retired, Pending: pending, Turn: turn}); err != nil {
		return err
	}
	session.QueuedMessages = kept
	return insertSession(tx, session)
}

type retiredQueue struct {
	Task     int64                   `json:"task,omitempty"`
	Messages []storage.QueuedMessage `json:"messages,omitempty"`
	Pending  *storage.QueuedMessage  `json:"pending,omitempty"`
	Turn     *storage.Turn           `json:"turn,omitempty"`
}

func recordRetiredQueue(ctx context.Context, tx *sql.Tx, id string, evidence retiredQueue) error {
	raw, err := json.Marshal(evidence)
	if err != nil {
		return err
	}
	eventq := eventdb.New(tx)
	seq, err := eventq.NextSessionEventSeq(ctx, id)
	if err != nil {
		return err
	}
	return insertSessionEvent(ctx, eventq, sessionevents.Event{SessionID: id, Seq: seq, Type: "task_queue_retired", Content: string(raw), At: time.Now().UTC()}, "")
}
