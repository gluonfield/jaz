package sqlite

import (
	"context"
	"database/sql"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
	"github.com/gluonfield/jaz/protocol/botcommitment"
)

func (s *Store) ListWatchBots() ([]string, error) {
	now := time.Now().UnixMilli()
	rows, err := botdb.New(s.db).ListCommitmentWatches(context.Background(), sql.NullString{})
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool)
	var bots []string
	for _, row := range rows {
		if seen[row.BotID] {
			continue
		}
		if _, ok := commitmentWatch(row).NextWake(now, row.BotReady != 0); ok {
			bots = append(bots, row.BotID)
			seen[row.BotID] = true
		}
	}
	return bots, nil
}

func reserveTaskWake(ctx context.Context, q *botdb.Queries, botID string, nowMS int64) error {
	rows, err := q.ListCommitmentWatches(ctx, sql.NullString{String: botID, Valid: true})
	if err != nil {
		return err
	}
	woken := false
	for _, row := range rows {
		retry, ok := commitmentWatch(row).NextWake(nowMS, row.BotReady != 0)
		if !ok {
			continue
		}
		if err := q.SetCommitmentRetry(ctx, botdb.SetCommitmentRetryParams{
			ID: row.ID, Progress: retry.Progress, AtMs: retry.AtMS, Attempts: retry.Attempts,
		}); err != nil {
			return err
		}
		woken = true
	}
	if !woken {
		return storage.ErrNothingStalled
	}
	return nil
}

func hasOwedTasks(ctx context.Context, q *botdb.Queries, botID string, nowMS int64) (bool, error) {
	rows, err := q.ListCommitmentWatches(ctx, sql.NullString{String: botID, Valid: true})
	if err != nil {
		return false, err
	}
	for _, row := range rows {
		if commitmentWatch(row).Owed(nowMS) {
			return true, nil
		}
	}
	return false, nil
}

func commitmentWatch(row botdb.ListCommitmentWatchesRow) botcommitment.Watch {
	return botcommitment.Watch{
		Status: row.Status, CheckAtMS: row.CheckAtMs,
		Retry:    botcommitment.Retry{Progress: row.WakeProgress, Attempts: row.WakeAttempts, AtMS: row.WakeAtMs},
		Progress: row.Progress, Moving: row.Moving != 0, Blocked: row.Blocked != 0,
	}
}
