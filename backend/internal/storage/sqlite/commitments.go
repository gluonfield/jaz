package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
	"github.com/gluonfield/jaz/protocol/botcommitment"
)

func (s *Store) OpenCommitment(commitment storage.Commitment) (storage.Commitment, error) {
	commitment.Status = storage.CommitmentPending
	commitment.OpenedAt = time.Now().UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	id, err := botdb.New(s.db).InsertCommitment(context.Background(), botdb.InsertCommitmentParams{
		BotID: commitment.BotID, Requester: commitment.Requester, Name: commitment.Name, Request: commitment.Request, Note: commitment.Note, OpenedAtMs: timeToMs(commitment.OpenedAt),
		OpenedTurnMs: loopTimeToMs(commitment.OpenedTurn), Status: commitment.Status,
	})
	commitment.ID = id
	return commitment, err
}

// OpenedTask reports whether a bot opened any task in its turn that began at
// turn.
func (s *Store) OpenedTask(botID string, turn time.Time) (bool, error) {
	return botdb.New(s.db).OpenedTask(context.Background(), botdb.OpenedTaskParams{BotID: botID, TurnMs: loopTimeToMs(turn)})
}

// Empty text/status and nil dependencies preserve their current values.
func (s *Store) UpdateCommitment(commitment storage.Commitment) (*sessionevents.Event, error) {
	ctx := context.Background()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	response, err := updateCommitment(ctx, tx, commitment, 0)
	if err != nil {
		return nil, err
	}
	return response, tx.Commit()
}

func updateCommitment(ctx context.Context, tx *sql.Tx, commitment storage.Commitment, deliveredQuestionSeq int64) (*sessionevents.Event, error) {
	q := botdb.New(tx)
	row, err := q.GetCommitment(ctx, commitment.ID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	var current botcommitment.State
	if row.BotID == commitment.BotID {
		current = botcommitment.State{
			Status: row.Status, QuestionSeq: row.QuestionSeq, ReplySeq: row.ReplySeq, CheckAtMS: row.CheckAtMs,
			Retry: botcommitment.Retry{Progress: row.WakeProgress, Attempts: row.WakeAttempts, AtMS: row.WakeAtMs},
		}
	}
	var next botcommitment.State
	if deliveredQuestionSeq != 0 {
		next, err = current.Ask(deliveredQuestionSeq)
	} else {
		next, err = current.Edit(commitment.Status, commitment.QuestionSeq, commitment.CheckAt)
	}
	if errors.Is(err, storage.ErrCommitmentNotOpen) {
		return nil, fmt.Errorf("#%d: %w", commitment.ID, err)
	}
	if err != nil {
		return nil, err
	}
	var response *sessionevents.Event
	if current.QuestionSeq != 0 && current.QuestionSeq != next.QuestionSeq {
		response, err = resolveTaskQuestion(ctx, tx, commitment.ID, next.QuestionSeq == 0)
		if err != nil {
			return nil, err
		}
	}
	return response, saveCommitmentEdit(ctx, q, commitment, next)
}

func saveCommitmentEdit(ctx context.Context, q *botdb.Queries, commitment storage.Commitment, next botcommitment.State) error {
	if err := writeCommitmentState(ctx, q, commitment, next); err != nil {
		return err
	}
	if commitment.DependsOn != nil {
		if err := q.DeleteCommitmentDependencies(ctx, commitment.ID); err != nil {
			return err
		}
		for _, prerequisite := range commitment.DependsOn {
			cycle, err := q.CommitmentDependencyCycle(ctx, botdb.CommitmentDependencyCycleParams{CommitmentID: commitment.ID, PrerequisiteID: prerequisite})
			if err != nil {
				return err
			}
			if cycle {
				return errors.New("task dependencies must have no cycles")
			}
			linked, err := q.LinkCommitmentDependency(ctx, botdb.LinkCommitmentDependencyParams{CommitmentID: commitment.ID, PrerequisiteID: prerequisite})
			if err != nil {
				return err
			}
			if linked == 0 {
				return fmt.Errorf("invalid prerequisite #%d: tasks must belong to the same bot and dependencies must have no cycles", prerequisite)
			}
		}
	}
	motions, err := q.ListCommitmentMotion(ctx, []int64{commitment.ID})
	if err != nil {
		return err
	}
	for _, motion := range motions {
		if err := botcommitment.CheckWork(next.Status, motion.Moving != 0, motion.Blocked != 0); err != nil {
			return err
		}
	}
	return nil
}

func writeCommitmentState(ctx context.Context, q *botdb.Queries, task storage.Commitment, next botcommitment.State) error {
	return q.UpdateCommitment(ctx, botdb.UpdateCommitmentParams{
		ID: task.ID, BotID: task.BotID, Name: nullDBString(task.Name), Request: nullDBString(task.Request), Note: nullDBString(task.Note),
		Status: next.Status, QuestionSeq: next.QuestionSeq, ReplySeq: next.ReplySeq, CheckAtMs: next.CheckAtMS,
		WakeProgress: next.Retry.Progress, WakeAttempts: next.Retry.Attempts, WakeAtMs: next.Retry.AtMS,
	})
}

// DropCommitment closes an open commitment without a delivery, saying why;
// not one that the answer of its bot's running turn delivers.
func (s *Store) DropCommitment(id int64, why string, at time.Time) error {
	ctx := context.Background()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := botdb.New(tx)
	row, err := q.CommitmentActivity(ctx, id)
	if err != nil {
		return err
	}
	if err := taskActivity(row).CheckClose(storage.CommitmentDropped); err != nil {
		return wrapClosureError(id, err)
	}
	if row.Status == storage.CommitmentStopped {
		if err := retireCommitmentQueues(ctx, tx, id, row.BotID, true); err != nil {
			return err
		}
	}
	if err := writeClosedCommitment(ctx, tx, id, storage.CommitmentDropped, why, at); err != nil {
		return err
	}
	return tx.Commit()
}

// closeDelivered closes as done the commitments a delivery written in the
// same transaction delivers.
func closeDelivered(ctx context.Context, tx *sql.Tx, ids []int64, at time.Time) error {
	for _, id := range ids {
		if err := closeDeliveredCommitment(ctx, tx, id, at); err != nil {
			return err
		}
	}
	return nil
}

// closeAnswered closes as done the commitments a finished turn's answer
// delivers. The answer was refused up front for any that could not close, so
// one that cannot close now was taken up again later in the turn and stays
// open.
func closeAnswered(ctx context.Context, tx *sql.Tx, ids []int64, at time.Time) error {
	for _, id := range ids {
		err := closeDeliveredCommitment(ctx, tx, id, at)
		if err != nil && !errors.Is(err, storage.ErrCommitmentNotOpen) && !errors.Is(err, storage.ErrCommitmentWorking) {
			return err
		}
	}
	return nil
}

func taskActivity(row botdb.CommitmentActivityRow) botcommitment.Activity {
	return botcommitment.Activity{
		Status: row.Status, RunningOrQueued: row.RunningOrQueued != 0,
		LiveWorker: row.LiveWorker != 0, StagedDelivery: row.StagedDelivery != 0,
	}
}

func wrapClosureError(id int64, err error) error {
	if errors.Is(err, storage.ErrCommitmentNotOpen) || errors.Is(err, storage.ErrCommitmentWorking) || errors.Is(err, storage.ErrCommitmentStaged) {
		return fmt.Errorf("#%d: %w", id, err)
	}
	return err
}

func checkCommitmentDelivery(ctx context.Context, q *botdb.Queries, id int64) error {
	row, err := q.CommitmentActivity(ctx, id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return wrapClosureError(id, taskActivity(row).CheckClose(storage.CommitmentDone))
}

func closeDeliveredCommitment(ctx context.Context, tx *sql.Tx, id int64, at time.Time) error {
	q := botdb.New(tx)
	if err := checkCommitmentDelivery(ctx, q, id); err != nil {
		return err
	}
	if err := writeClosedCommitment(ctx, tx, id, storage.CommitmentDone, "", at); err != nil {
		return err
	}
	return q.DropDeliveredResults(ctx, id)
}

func writeClosedCommitment(ctx context.Context, tx *sql.Tx, id int64, status, note string, at time.Time) error {
	if _, err := resolveTaskQuestion(ctx, tx, id, false); err != nil {
		return err
	}
	return botdb.New(tx).CloseCommitment(ctx, botdb.CloseCommitmentParams{
		ID: id, Status: status, Note: nullDBString(note), ClosedAtMs: sql.NullInt64{Int64: timeToMs(at), Valid: true},
	})
}

// LinkCommitmentThread has a thread the bot started, which may already serve
// other tasks, serve its open commitment too. Retention may have archived it
// as finished work; serving an open commitment, it is work again.
func (s *Store) LinkCommitmentThread(bot, thread string, commitment int64) error {
	session, err := s.LoadSession(thread)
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
	q := botdb.New(tx)
	if err := taskAdmission(ctx, q, session.ID); err != nil {
		return err
	}
	if err := linkCommitmentThread(ctx, q, bot, session.ID, commitment); err != nil {
		return err
	}
	if _, err := threaddb.New(tx).SetArchived(ctx, threaddb.SetArchivedParams{Archived: 0, Ids: []string{session.ID}}); err != nil {
		return err
	}
	return tx.Commit()
}

func linkCommitmentThread(ctx context.Context, q *botdb.Queries, bot, thread string, commitment int64) error {
	rows, err := q.CommitmentStart(ctx, botdb.CommitmentStartParams{ID: commitment, BotID: bot})
	if err != nil {
		return err
	}
	var current string
	blocked := false
	for _, row := range rows {
		current = row.Status
		blocked = blocked || botcommitment.IsOpen(row.PrerequisiteStatus)
	}
	status, err := botcommitment.Start(current, blocked)
	if err != nil {
		return fmt.Errorf("#%d: %w for a thread this bot started", commitment, err)
	}
	linked, err := q.LinkCommitmentThread(ctx, botdb.LinkCommitmentThreadParams{ThreadID: thread, CommitmentID: commitment, BotID: bot})
	if err != nil {
		return err
	}
	if linked == 0 {
		return fmt.Errorf("#%d: %w for a thread this bot started", commitment, storage.ErrCommitmentNotOpen)
	}
	return q.StartCommitment(ctx, botdb.StartCommitmentParams{Status: status, ID: commitment})
}

func (s *Store) LoadCommitment(id int64) (storage.Commitment, error) {
	ctx := context.Background()
	q := botdb.New(s.db)
	row, err := q.GetCommitment(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.Commitment{}, storage.ErrCommitmentNotOpen
	}
	if err != nil {
		return storage.Commitment{}, err
	}
	commitments, err := withThreads(ctx, q, []botdb.BotCommitment{row})
	if err != nil {
		return storage.Commitment{}, err
	}
	return commitments[0], nil
}

// ListOpenCommitments returns what a bot owes, oldest first.
func (s *Store) ListOpenCommitments(ctx context.Context, botID string) ([]storage.Commitment, error) {
	q := botdb.New(s.db)
	rows, err := q.ListOpenCommitments(ctx, botID)
	if err != nil {
		return nil, err
	}
	return withThreads(ctx, q, rows)
}

// ListClosedCommitments returns a bot's commitments closed since since,
// newest first.
func (s *Store) ListClosedCommitments(ctx context.Context, botID string, since time.Time) ([]storage.Commitment, error) {
	q := botdb.New(s.db)
	rows, err := q.ListClosedCommitments(ctx, botdb.ListClosedCommitmentsParams{BotID: botID, SinceMs: sql.NullInt64{Int64: timeToMs(since), Valid: true}})
	if err != nil {
		return nil, err
	}
	return withThreads(ctx, q, rows)
}

func withThreads(ctx context.Context, q *botdb.Queries, rows []botdb.BotCommitment) ([]storage.Commitment, error) {
	if len(rows) == 0 {
		return nil, nil
	}
	ids := make([]int64, 0, len(rows))
	var open []int64
	for _, row := range rows {
		ids = append(ids, row.ID)
		if botcommitment.IsOpen(row.Status) {
			open = append(open, row.ID)
		}
	}
	links, err := q.ListCommitmentThreads(ctx, ids)
	if err != nil {
		return nil, err
	}
	motion := map[int64]botdb.ListCommitmentMotionRow{}
	if len(open) > 0 {
		motions, err := q.ListCommitmentMotion(ctx, open)
		if err != nil {
			return nil, err
		}
		for _, row := range motions {
			motion[row.ID] = row
		}
	}
	prerequisites, err := q.ListCommitmentDependencies(ctx, ids)
	if err != nil {
		return nil, err
	}
	dependencies := map[int64][]int64{}
	for _, row := range prerequisites {
		dependencies[row.CommitmentID] = append(dependencies[row.CommitmentID], row.PrerequisiteID)
	}
	threads := map[int64][]storage.CommitmentThread{}
	for _, link := range links {
		threads[link.CommitmentID] = append(threads[link.CommitmentID], storage.CommitmentThread{
			ID:          link.ThreadID,
			ParentID:    link.ParentID,
			Slug:        link.Slug,
			Title:       link.Title.String,
			State:       link.State,
			Status:      link.Status,
			UpdatedAt:   msToTime(link.UpdatedAtMs),
			CompletedAt: msToTime(link.LastCompletedAtMs),
		})
	}
	questions, err := q.ListCommitmentQuestions(ctx, ids)
	if err != nil {
		return nil, err
	}
	question := map[int64]string{}
	for _, row := range questions {
		question[row.ID] = row.Question
	}
	opening, err := q.ListCommitmentOpeningMessages(ctx, ids)
	if err != nil {
		return nil, err
	}
	openingSeq := map[int64]int64{}
	for _, row := range opening {
		at, err := time.Parse(time.RFC3339Nano, row.Answers)
		if err == nil && at.UnixMilli() == row.OpenedTurnMs && openingSeq[row.ID] == 0 {
			openingSeq[row.ID] = row.Seq
		}
	}
	commitments := make([]storage.Commitment, 0, len(rows))
	for _, row := range rows {
		var checkAt *time.Time
		if row.CheckAtMs > 0 {
			at := msToTime(row.CheckAtMs)
			checkAt = &at
		}
		progress, hasProgress := motion[row.ID]
		watch := botcommitment.Watch{
			Status: row.Status, Retry: botcommitment.Retry{Attempts: row.WakeAttempts},
			Moving: progress.Moving != 0, Blocked: progress.Blocked != 0,
		}
		commitments = append(commitments, storage.Commitment{
			ID: row.ID, BotID: row.BotID, Requester: row.Requester, Name: row.Name, Request: row.Request, Note: row.Note, QuestionSeq: row.QuestionSeq, Question: question[row.ID], OpeningSeq: openingSeq[row.ID], ReplySeq: row.ReplySeq, CheckAt: checkAt, DependsOn: dependencies[row.ID],
			Moving: watch.Moving, Blocked: watch.Blocked, Stalled: hasProgress && watch.Stalled(), Status: row.Status,
			OpenedAt: msToTime(row.OpenedAtMs), OpenedTurn: msToTime(row.OpenedTurnMs), ClosedAt: msToTime(row.ClosedAtMs.Int64), Threads: threads[row.ID],
		})
	}
	return commitments, nil
}
