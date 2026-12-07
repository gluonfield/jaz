package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/loopdb"
)

func (s *Store) NewLoopID() string {
	return "loop-" + s.NewSessionID()
}

func (s *Store) NewRunID() string {
	return "run-" + s.NewSessionID()
}

func (s *Store) LoadLoop(id string) (loops.Loop, error) {
	row, err := loopdb.New(s.db).GetLoop(context.Background(), id)
	if err != nil {
		return loops.Loop{}, err
	}
	return loopFromDB(row), nil
}

func (s *Store) ListLoops() ([]loops.Loop, error) {
	return s.ListLoopsForWorkspace("")
}

func (s *Store) ListLoopsForWorkspace(workspaceID string) ([]loops.Loop, error) {
	rows, err := loopdb.New(s.db).ListLoops(context.Background(), loopdb.ListLoopsParams{
		DeletedStatus:     loops.StatusDeleted,
		FilterWorkspaceID: workspaceID,
	})
	if err != nil {
		return nil, err
	}
	out := make([]loops.Loop, 0, len(rows))
	for _, row := range rows {
		out = append(out, loopFromDB(row))
	}
	return out, nil
}

func (s *Store) ListRuns(loopID string, limit int) ([]loops.Run, error) {
	if limit <= 0 {
		limit = 20
	}
	return runsFromDB(loopdb.New(s.db).ListRunsByLoop(context.Background(), loopdb.ListRunsByLoopParams{
		LoopID: loopID,
		Limit:  int64(limit),
	}))
}

func (s *Store) ListThreadRuns(loopID string, limit int) ([]loops.Run, error) {
	return runsFromDB(loopdb.New(s.db).ListThreadRunsByLoop(context.Background(), loopdb.ListThreadRunsByLoopParams{LoopID: loopID, Limit: int64(limit)}))
}

func (s *Store) LoadRun(id string) (loops.Run, error) {
	row, err := loopdb.New(s.db).GetRun(context.Background(), id)
	if err != nil {
		return loops.Run{}, err
	}
	return runFromDB(row), nil
}

// RunBefore is the run of the same loop created before runID, if any.
func (s *Store) RunBefore(runID string) (loops.Run, error) {
	row, err := loopdb.New(s.db).GetRunBefore(context.Background(), runID)
	if errors.Is(err, sql.ErrNoRows) {
		return loops.Run{}, nil
	}
	return runFromDB(row), err
}

func (s *Store) ListDueLoopIDs(now time.Time) ([]string, error) {
	return loopdb.New(s.db).ListDueLoopIDs(context.Background(), loopdb.ListDueLoopIDsParams{
		ActiveStatus: loops.StatusActive,
		NowMs:        loopTimeToMs(now),
	})
}

func (s *Store) ListActiveRunIDs() ([]string, error) {
	return loopdb.New(s.db).ListActiveRunIDs(context.Background(), loopdb.ListActiveRunIDsParams{
		StartingStatus: loops.RunStatusStarting,
		RunningStatus:  loops.RunStatusRunning,
	})
}

func (s *Store) ActiveRuns(loopID string) ([]loops.Run, error) {
	return runsFromDB(loopdb.New(s.db).ListActiveRunsForLoop(context.Background(), loopdb.ListActiveRunsForLoopParams{
		LoopID:         loopID,
		StartingStatus: loops.RunStatusStarting,
		RunningStatus:  loops.RunStatusRunning,
	}))
}

func runsFromDB(rows []loopdb.LoopRun, err error) ([]loops.Run, error) {
	if err != nil {
		return nil, err
	}
	runs := make([]loops.Run, 0, len(rows))
	for _, row := range rows {
		runs = append(runs, runFromDB(row))
	}
	return runs, nil
}

func (s *Store) LastFinishedAt(loopID, status string) (time.Time, error) {
	ms, err := loopdb.New(s.db).GetLastFinishedAt(context.Background(), loopdb.GetLastFinishedAtParams{LoopID: loopID, Status: status})
	return msToTime(ms), err
}

func (s *Store) EventSeen(loopID, eventID string) (bool, error) {
	seen, err := loopdb.New(s.db).LoopEventSeen(context.Background(), loopdb.LoopEventSeenParams{LoopID: loopID, EventID: eventID})
	return seen, err
}

func (s *Store) LatestEventAt(loopID string) (time.Time, error) {
	ms, err := loopdb.New(s.db).GetLatestLoopEventAt(context.Background(), loopID)
	return msToTime(ms), err
}

func (s *Store) PruneEvents(loopID string, before time.Time) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return loopdb.New(s.db).PruneLoopEvents(context.Background(), loopdb.PruneLoopEventsParams{LoopID: loopID, BeforeMs: loopTimeToMs(before)})
}

func (s *Store) SaveLoop(loop loops.Loop) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return upsertLoop(context.Background(), loopdb.New(s.db), loop)
}

// DeleteSpaceLoops deletes the routines of a deleted project.
func (s *Store) DeleteSpaceLoops(spaceID string, at time.Time) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return loopdb.New(s.db).DeleteSpaceLoops(context.Background(), loopdb.DeleteSpaceLoopsParams{SpaceID: spaceID, UpdatedAtMs: loopTimeToMs(at)})
}

func (s *Store) SaveRun(run loops.Run) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return upsertRun(context.Background(), loopdb.New(s.db), run)
}

func (s *Store) SaveLoops(items []loops.Loop) error {
	if len(items) == 0 {
		return nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return s.withLoopTxLocked(func(q *loopdb.Queries) error {
		for _, loop := range items {
			if err := upsertLoop(context.Background(), q, loop); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) SaveRunAndLoop(run loops.Run, loop *loops.Loop, taken ...loops.SeenEvent) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return s.withLoopTxLocked(func(q *loopdb.Queries) error {
		ctx := context.Background()
		if err := upsertRun(ctx, q, run); err != nil {
			return err
		}
		for _, event := range taken {
			if err := q.InsertLoopEvent(ctx, loopdb.InsertLoopEventParams{
				LoopID: event.LoopID, EventID: event.ID, RunID: event.RunID, AtMs: loopTimeToMs(event.At),
			}); err != nil {
				return err
			}
		}
		if loop == nil {
			return nil
		}
		return upsertLoop(ctx, q, *loop)
	})
}

func (s *Store) withLoopTxLocked(fn func(*loopdb.Queries) error) error {
	tx, err := s.db.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(loopdb.New(tx)); err != nil {
		return err
	}
	return tx.Commit()
}

func upsertLoop(ctx context.Context, q *loopdb.Queries, loop loops.Loop) error {
	return q.UpsertLoop(ctx, loopdb.UpsertLoopParams{
		ID:              loop.ID,
		Name:            loop.Name,
		Prompt:          loop.Prompt,
		ScheduleKind:    loop.Schedule.Kind,
		ScheduleExpr:    loop.Schedule.Expr,
		Timezone:        loop.Schedule.Timezone,
		Status:          loop.Status,
		Runtime:         loop.Runtime,
		AcpAgent:        nullDBString(loop.ACPAgent),
		ModelProvider:   loop.ModelProvider,
		Model:           loop.Model,
		ReasoningEffort: loop.ReasoningEffort,
		Directory:       loop.Directory,
		MemoryPath:      loop.MemoryPath,
		NextRunAtMs:     loopTimeToMs(loop.NextRunAt),
		LastRunAtMs:     loopTimeToMs(loop.LastRunAt),
		LastRunID:       nullDBString(loop.LastRunID),
		LastRunThreadID: nullDBString(loop.LastRunThreadID),
		LastRunStatus:   nullDBString(loop.LastRunStatus),
		LastError:       nullDBString(loop.LastError),
		CreatedAtMs:     loopTimeToMs(loop.CreatedAt),
		UpdatedAtMs:     loopTimeToMs(loop.UpdatedAt),
		BotID:           loop.BotID,
		EventTrigger:    encodeTrigger(loop.Trigger),
		WebhookHash:     loop.WebhookHash,
		WhenMissed:      loop.WhenMissed,
		Thread:          loop.Thread,
		KeepRunning:     boolInt(loop.KeepRunning),
		WorkspaceID:     firstNonEmpty(loop.WorkspaceID, storage.LocalWorkspaceID),
		SpaceID:         loop.SpaceID,
	})
}

func upsertRun(ctx context.Context, q *loopdb.Queries, run loops.Run) error {
	return q.UpsertRun(ctx, loopdb.UpsertRunParams{
		ID:             run.ID,
		LoopID:         run.LoopID,
		ThreadID:       nullDBString(run.ThreadID),
		ScheduledForMs: loopTimeToMs(run.ScheduledFor),
		StartedAtMs:    loopTimeToMs(run.StartedAt),
		FinishedAtMs:   loopTimeToMs(run.FinishedAt),
		Status:         run.Status,
		Error:          nullDBString(run.Error),
		CreatedAtMs:    loopTimeToMs(run.CreatedAt),
		Reason:         run.Reason,
		Delivered:      boolInt(run.Delivered),
	})
}

func loopFromDB(row loopdb.Loop) loops.Loop {
	return loops.Loop{
		ID:              row.ID,
		WorkspaceID:     firstNonEmpty(row.WorkspaceID, storage.LocalWorkspaceID),
		Name:            row.Name,
		Prompt:          row.Prompt,
		Schedule:        loops.Schedule{Kind: row.ScheduleKind, Expr: row.ScheduleExpr, Timezone: row.Timezone},
		Status:          row.Status,
		Runtime:         row.Runtime,
		ACPAgent:        row.AcpAgent.String,
		ModelProvider:   row.ModelProvider,
		Model:           row.Model,
		ReasoningEffort: row.ReasoningEffort,
		Directory:       row.Directory,
		MemoryPath:      row.MemoryPath,
		NextRunAt:       msToTime(row.NextRunAtMs),
		LastRunAt:       msToTime(row.LastRunAtMs),
		LastRunID:       row.LastRunID.String,
		LastRunThreadID: row.LastRunThreadID.String,
		LastRunStatus:   row.LastRunStatus.String,
		LastError:       row.LastError.String,
		CreatedAt:       msToTime(row.CreatedAtMs),
		UpdatedAt:       msToTime(row.UpdatedAtMs),
		BotID:           row.BotID,
		Trigger:         decodeTrigger(row.EventTrigger),
		WebhookHash:     row.WebhookHash,
		WhenMissed:      row.WhenMissed,
		Thread:          row.Thread,
		KeepRunning:     row.KeepRunning != 0,
		SpaceID:         row.SpaceID,
	}
}

func encodeTrigger(trigger *loops.Trigger) string {
	if trigger == nil {
		return ""
	}
	raw, _ := json.Marshal(trigger)
	return string(raw)
}

func decodeTrigger(raw string) *loops.Trigger {
	if raw == "" {
		return nil
	}
	var trigger loops.Trigger
	if json.Unmarshal([]byte(raw), &trigger) != nil {
		return nil
	}
	return &trigger
}

func runFromDB(row loopdb.LoopRun) loops.Run {
	return loops.Run{
		ID:           row.ID,
		LoopID:       row.LoopID,
		ThreadID:     row.ThreadID.String,
		ScheduledFor: msToTime(row.ScheduledForMs),
		StartedAt:    msToTime(row.StartedAtMs),
		FinishedAt:   msToTime(row.FinishedAtMs),
		Status:       row.Status,
		Error:        row.Error.String,
		CreatedAt:    msToTime(row.CreatedAtMs),
		Reason:       row.Reason,
		Delivered:    row.Delivered != 0,
	}
}

func loopTimeToMs(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UTC().UnixMilli()
}
