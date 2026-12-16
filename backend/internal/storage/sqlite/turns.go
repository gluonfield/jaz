package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
	"github.com/gluonfield/jaz/protocol/swarm"
	"github.com/gluonfield/jaz/protocol/turnengine"
)

func hasSwarmOptIn(messages []storage.Message) bool {
	return slices.ContainsFunc(messages, func(message storage.Message) bool {
		if message.Role != "user" || !message.FromUser || !swarm.ExplicitStart(message.Content) {
			return false
		}
		// Live voice forwards an agent-written prompt alongside the user's transcript.
		return !slices.ContainsFunc(message.Blocks, func(block storage.Block) bool {
			return block.Type == storage.BlockTypeVoiceContext
		})
	})
}

func (s *Store) StartSessionTurn(id string, turn storage.Turn, messages ...storage.Message) error {
	turn.SwarmAuthorized = hasSwarmOptIn(messages)
	if turn.StartedAt.IsZero() {
		turn.StartedAt = time.Now().UTC()
	}
	s.writeMu.Lock()
	err := func() error {
		tx, err := s.db.BeginTx(context.Background(), nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		rows, err := threaddb.New(tx).StartSessionTurn(context.Background(), threaddb.StartSessionTurnParams{
			ID: id, Turn: sessionTurnJSON(&turn), StartedAtMs: timeToMs(turn.StartedAt),
		})
		if err != nil {
			return err
		}
		if rows == 0 {
			if _, err := threaddb.New(tx).GetSession(context.Background(), id); err != nil {
				return err
			}
			return storage.ErrArchivedWorker
		}
		if turn.DispatchID != "" {
			rows, err := threaddb.New(tx).DispatchPendingSend(context.Background(), threaddb.DispatchPendingSendParams{ThreadID: id, TurnID: turn.DispatchID})
			if err != nil {
				return err
			}
			if rows == 0 {
				return storage.ErrQueueChanged
			}
		} else if err := appendMessageRecords(tx, id, messages, turn.StartedAt); err != nil {
			return err
		}
		return tx.Commit()
	}()
	s.writeMu.Unlock()
	if err == nil {
		s.mirrorMessageRecords(id, messages)
		if current, loadErr := s.LoadSession(id); loadErr == nil {
			s.mirrorSession(current)
		}
	}
	return err
}

// ClaimTurn starts turn on the thread unless another turn holds it, and
// reports whether it started it.
func (s *Store) ClaimTurn(id string, turn storage.Turn) (bool, error) {
	turn.StartedAt = time.Now().UTC()
	s.writeMu.Lock()
	started, err := threaddb.New(s.db).ClaimTurn(context.Background(), threaddb.ClaimTurnParams{
		ID: id, Turn: sessionTurnJSON(&turn), StartedAtMs: timeToMs(turn.StartedAt),
	})
	s.writeMu.Unlock()
	if err != nil || started == 0 {
		return false, err
	}
	if current, loadErr := s.LoadSession(id); loadErr == nil {
		s.mirrorSession(current)
	}
	return true, nil
}

// OweTurn has the thread's running turn, if any, also owe whom owed owes
// (see storage.Turn.Owing).
func (s *Store) OweTurn(id string, owed storage.Turn) error {
	ctx := context.Background()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := threaddb.New(tx)
	raw, err := q.GetRunningTurn(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	running, err := parseSessionTurn(raw)
	if err != nil {
		return err
	}
	turn := running.Owing(owed)
	if err := q.SetRunningTurn(ctx, threaddb.SetRunningTurnParams{ID: id, Turn: sessionTurnJSON(&turn)}); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) SetTurnPromptState(id, agentSessionID string, startedAt time.Time, state storage.PromptState) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	updated, err := threaddb.New(s.db).SetTurnPromptState(context.Background(), threaddb.SetTurnPromptStateParams{ID: id, AgentSessionID: nullDBString(agentSessionID), StartedAt: startedAt.UTC().Format(time.RFC3339Nano), State: string(state)})
	if err == nil && updated == 0 {
		return fmt.Errorf("%s: turn or agent session changed before prompt state was recorded", id)
	}
	return err
}

// AppendTurnReply adds a reply to the running turn's answer, with the
// commitments it delivers.
func (s *Store) AppendTurnReply(id, message string, done []int64) error {
	if done == nil {
		done = []int64{}
	}
	ids, err := json.Marshal(done)
	if err != nil {
		return err
	}
	ctx := context.Background()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, commitment := range done {
		if err := checkCommitmentDelivery(ctx, botdb.New(tx), commitment); err != nil {
			return err
		}
	}
	updated, err := threaddb.New(tx).AppendTurnReply(ctx, threaddb.AppendTurnReplyParams{ID: id, Message: message, Done: string(ids)})
	if err != nil {
		return err
	}
	if updated == 0 {
		return fmt.Errorf("%s has no active reply turn", id)
	}
	return tx.Commit()
}

// UpdateTurn applies update to the running turn, with the messages that show
// the input, together or not at all.
func (s *Store) UpdateTurn(id string, update storage.TurnUpdate, messages ...storage.Message) error {
	ctx := context.Background()
	s.writeMu.Lock()
	err := func() error {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		q := threaddb.New(tx)
		updated, err := q.SetTurnIntent(ctx, threaddb.SetTurnIntentParams{
			ID: id, GoalRequested: boolInt(update.GoalRequested), ParentVisible: boolInt(update.ParentVisible), NotifyParent: boolInt(update.NotifyParent),
			SwarmAuthorized: boolInt(hasSwarmOptIn(messages)),
		})
		if err != nil {
			return err
		}
		if updated == 0 {
			return fmt.Errorf("%s has no active turn", id)
		}
		if update.ExpectedTurnID != "" || update.QueuedSteer != nil {
			row, err := q.GetSession(ctx, id)
			if err != nil {
				return err
			}
			current, err := sessionFromDB(row)
			if err != nil {
				return err
			}
			cmd := turnengine.Command{Mode: turnengine.SteerMode, ExpectedID: update.ExpectedTurnID}
			if update.QueuedSteer != nil {
				cmd.Mode = turnengine.PromoteMode
				cmd.ID = update.QueuedSteer.ID
			}
			if current.DecideTurn(storage.TurnInput{Command: cmd, CanSteer: true}) != turnengine.Steer {
				return storage.ErrQueueChanged
			}
			if update.QueuedSteer != nil {
				_, kept, err := storage.TakeQueuedMessage(current.QueuedMessages, *update.QueuedSteer)
				if err != nil {
					return err
				}
				queue, err := storage.MarshalQueuedMessages(kept)
				if err != nil {
					return err
				}
				if err := q.SetQueuedMessages(ctx, threaddb.SetQueuedMessagesParams{ID: id, QueuedMessages: queue}); err != nil {
					return err
				}
			}
		}
		if update.User {
			if err := q.SetTurnAnswersUser(ctx, id); err != nil {
				return err
			}
		}
		steer := update.Steer
		path := "$.steers"
		if update.AdmittedSteer != nil {
			steer = update.AdmittedSteer
			path = "$.native_steers"
		}
		if steer != nil {
			raw, err := json.Marshal(steer)
			if err != nil {
				return err
			}
			if err := q.AppendTurnSteer(ctx, threaddb.AppendTurnSteerParams{ID: id, Path: path, Steer: string(raw)}); err != nil {
				return err
			}
		}
		now := time.Now().UTC()
		if err := appendMessageRecords(tx, id, messages, now); err != nil {
			return err
		}
		return tx.Commit()
	}()
	s.writeMu.Unlock()
	if err == nil {
		s.mirrorMessageRecords(id, messages)
	}
	return err
}

// KeepTurnSteers moves the taken steers out of the replay queue.
func (s *Store) KeepTurnSteers(id string, n int) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return threaddb.New(s.db).KeepTurnSteers(context.Background(), threaddb.KeepTurnSteersParams{ID: id, Keep: int64(n)})
}

func (s *Store) SetTurnRetries(id string, retries int) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	updated, err := threaddb.New(s.db).SetTurnRetries(context.Background(), threaddb.SetTurnRetriesParams{ID: id, Retries: int64(retries)})
	if err == nil && updated == 0 {
		return fmt.Errorf("%s has no active turn", id)
	}
	return err
}

func (s *Store) ClaimQueuedTurn(session storage.Session, prompt storage.QueuedMessage) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := threaddb.New(tx)
	row, err := q.GetSession(ctx, session.ID)
	if err != nil {
		return err
	}
	current, err := sessionFromDB(row)
	if err != nil {
		return err
	}
	if current.IsArchivedWorker() {
		return storage.ErrArchivedWorker
	}
	if current.Status == storage.StatusRunning {
		return storage.ErrThreadRunning
	}
	tasks := botdb.New(tx)
	if err := taskAdmission(ctx, tasks, current.ID); err != nil {
		return err
	}
	prompt, kept, err := storage.ClaimQueuedMessage(current.QueuedMessages, prompt)
	if err != nil {
		return err
	}
	queue, err := storage.MarshalQueuedMessages(kept)
	if err != nil {
		return err
	}
	if err := queuedTaskAdmission(ctx, tasks, current.ID, prompt); err != nil {
		if !errors.Is(err, storage.ErrTaskStopped) && !errors.Is(err, storage.ErrNothingStalled) {
			return err
		}
		if err := recordRetiredQueue(ctx, tx, current.ID, retiredQueue{Messages: []storage.QueuedMessage{prompt}}); err != nil {
			return err
		}
		if err := q.SetQueuedMessages(ctx, threaddb.SetQueuedMessagesParams{ID: current.ID, QueuedMessages: queue}); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		return storage.ErrQueueChanged
	}
	if current.Title == "" {
		current.Title = session.Title
	}
	now := time.Now().UTC()
	turn := prompt.Turn(now)
	if err := recordPendingSends(ctx, tx, current.ID, *turn.PendingMessage); err != nil {
		return err
	}
	claimed, err := q.ClaimQueuedTurn(ctx, threaddb.ClaimQueuedTurnParams{
		ID: current.ID, QueuedMessages: queue, Title: nullDBString(current.Title),
		Turn: sessionTurnJSON(turn), StartedAtMs: timeToMs(now),
	})
	if err == nil && claimed == 0 {
		return storage.ErrThreadRunning
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) FinishSessionTurn(id, status, errorMessage string, at time.Time, deliveries []storage.TurnDelivery) error {
	if err := s.finishSessionTurn(id, status, errorMessage, at, deliveries); err != nil {
		return err
	}
	ids := []string{id}
	for _, delivery := range deliveries {
		ids = append(ids, delivery.SessionID)
	}
	for _, id := range ids {
		if current, err := s.LoadSession(id); err == nil {
			s.mirrorSession(current)
		}
	}
	s.notifySessionEventCompaction()
	return nil
}

func (s *Store) finishSessionTurn(id, status, errorMessage string, at time.Time, deliveries []storage.TurnDelivery) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := threaddb.New(tx)
	nextAgent, err := stagedSwarmModel(ctx, tx, id)
	if err != nil {
		return err
	}
	updated, err := q.FinishSessionTurn(ctx, threaddb.FinishSessionTurnParams{
		ID: id, Status: status, Error: nullDBString(errorMessage), FinishedAtMs: timeToMs(at),
	})
	if err != nil || updated == 0 {
		return err
	}
	if nextAgent != nil {
		if _, err := switchSessionAgent(ctx, tx, id, *nextAgent, at); err != nil {
			return err
		}
	}
	for _, delivery := range deliveries {
		if delivery.Message.Kind == storage.QueuedMessageKindTaskWake ||
			delivery.Fallback != nil && delivery.Fallback.Kind == storage.QueuedMessageKindTaskWake {
			return fmt.Errorf("a finished turn's delivery cannot wake a bot")
		}
		dormant := false
		for _, id := range delivery.Closes {
			task, err := botdb.New(tx).GetCommitment(ctx, id)
			if err != nil {
				return err
			}
			dormant = dormant || task.Status == storage.CommitmentStopped
		}
		if dormant {
			continue
		}
		queued, err := s.queueMessage(ctx, tx, delivery.SessionID, delivery.Message)
		if err != nil {
			return err
		}
		if !queued && delivery.Fallback != nil {
			if _, err := s.queueMessage(ctx, tx, id, *delivery.Fallback); err != nil {
				return err
			}
		}
		if !queued {
			continue
		}
		if err := closeAnswered(ctx, botdb.New(tx), delivery.Closes, at); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// QueueTurn queues a delivery for its thread's next turn and closes the
// commitments it delivers, or records the stalls it wakes its bot about,
// together or not at all.
func (s *Store) QueueTurn(delivery storage.TurnDelivery) error {
	if delivery.Fallback != nil {
		return fmt.Errorf("a queued turn has no fallback")
	}
	ctx := context.Background()
	s.writeMu.Lock()
	err := func() error {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		queued, err := s.queueMessage(ctx, tx, delivery.SessionID, delivery.Message)
		if err != nil {
			return err
		}
		if !queued {
			return fmt.Errorf("%s: %w", delivery.SessionID, storage.ErrSessionNotFound)
		}
		if err := closeDelivered(ctx, botdb.New(tx), delivery.Closes, time.Now()); err != nil {
			return err
		}
		return tx.Commit()
	}()
	s.writeMu.Unlock()
	if err == nil {
		if current, loadErr := s.LoadSession(delivery.SessionID); loadErr == nil {
			s.mirrorSession(current)
		}
	}
	return err
}

// queueMessage reserves a watchdog retry and appends its wake in the caller's transaction.
func (s *Store) queueMessage(ctx context.Context, tx *sql.Tx, thread string, message storage.QueuedMessage) (bool, error) {
	tasks := botdb.New(tx)
	if err := taskSenderAdmission(ctx, tasks, message); err != nil {
		if errors.Is(err, storage.ErrTaskStopped) {
			return true, nil
		}
		return false, err
	}
	if message.Kind == storage.QueuedMessageKindTaskWake {
		if err := reserveTaskWake(ctx, tasks, thread, time.Now().UnixMilli()); err != nil {
			return false, err
		}
	}
	message.ID = s.NewSessionID()
	raw, err := storage.MarshalQueuedMessage(&message)
	if err != nil {
		return false, err
	}
	updated, err := threaddb.New(tx).AppendQueuedTurn(ctx, threaddb.AppendQueuedTurnParams{ID: thread, Message: raw})
	return updated > 0, err
}

func sessionTurnJSON(turn *storage.Turn) string {
	if turn == nil {
		return ""
	}
	data, _ := json.Marshal(turn)
	return string(data)
}

func parseSessionTurn(raw string) (*storage.Turn, error) {
	var turn *storage.Turn
	if raw == "" {
		return nil, nil
	}
	err := json.Unmarshal([]byte(raw), &turn)
	return turn, err
}
