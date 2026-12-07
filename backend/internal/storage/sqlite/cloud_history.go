package sqlite

import (
	"context"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/cloudmirror"
)

func (s *Store) ListCloudHistoryPages(ctx context.Context, accountID, threadID string) ([]storage.CloudHistoryPage, error) {
	rows, err := cloudmirror.New(s.db).ListCloudHistoryPages(ctx, cloudmirror.ListCloudHistoryPagesParams{
		AccountID: accountID, ThreadID: threadID,
	})
	if err != nil {
		return nil, err
	}
	pages := make([]storage.CloudHistoryPage, len(rows))
	for i, row := range rows {
		pages[i] = storage.CloudHistoryPage{
			AfterSeq: row.AfterSeq, ReplayCursor: row.ReplayCursor, HistoryRevision: row.HistoryRevision, Body: row.Body,
		}
	}
	return pages, nil
}

// The last delta may cross the byte threshold so a subsequent mirror read requests a new snapshot.
func (s *Store) SaveCloudHistoryPage(ctx context.Context, accountID, threadID string, page storage.CloudHistoryPage) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	q := cloudmirror.New(s.db)
	params := cloudmirror.SaveCloudHistoryPageParams{
		AccountID: accountID, ThreadID: threadID, AfterSeq: page.AfterSeq, Body: page.Body,
		ReplayCursor: page.ReplayCursor, HistoryRevision: page.HistoryRevision,
		MaxPages: storage.CloudHistoryMirrorMaxPages, MaxBytes: storage.CloudHistoryMirrorMaxBytes,
	}
	if page.AfterSeq >= 0 {
		return q.SaveCloudHistoryPage(ctx, params)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q = q.WithTx(tx)
	if err := q.SaveCloudHistoryPage(ctx, params); err != nil {
		return err
	}
	if err := q.PruneCloudHistoryPages(ctx, cloudmirror.PruneCloudHistoryPagesParams{
		AccountID: accountID, ThreadID: threadID, ReplayCursor: page.ReplayCursor, HistoryRevision: page.HistoryRevision,
	}); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) DeleteCloudHistoryPages(ctx context.Context, accountID, threadID string, revision int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	return cloudmirror.New(s.db).DeleteCloudHistoryPages(ctx, cloudmirror.DeleteCloudHistoryPagesParams{
		AccountID: accountID, ThreadID: threadID, Revision: revision,
	})
}
