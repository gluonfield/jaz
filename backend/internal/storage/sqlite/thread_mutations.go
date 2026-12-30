package sqlite

import (
	"cmp"
	"context"
	"database/sql"
	"os"

	"github.com/gluonfield/jaz/backend/internal/storage"
	appsdb "github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/apps"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/threaddb"
)

func (s *Store) PatchThread(id string, title, spaceID *string) (storage.Session, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	params := threaddb.PatchThreadParams{ID: id, SpaceID: spaceID}
	if title != nil {
		params.Title = sql.NullString{String: *title, Valid: true}
	}
	rows, err := threaddb.New(s.db).PatchThread(context.Background(), params)
	if err != nil {
		return storage.Session{}, err
	}
	if rows == 0 {
		return storage.Session{}, storage.ErrSessionNotFound
	}
	session, err := s.loadSession(id)
	if err == nil {
		s.mirrorSession(session)
	}
	return session, err
}

func (s *Store) DeleteThread(id string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := threaddb.New(tx)
	if main, err := q.IsMainBot(ctx, id); err != nil || main {
		return cmp.Or(err, storage.ErrMainBot)
	}
	if err := q.DetachThreadChildren(ctx, nullDBString(id)); err != nil {
		return err
	}
	rows, err := q.DeleteThread(ctx, id)
	if err != nil {
		return err
	}
	if rows == 0 {
		return storage.ErrSessionNotFound
	}
	aq := appsdb.New(tx)
	dirs, err := aq.ThreadAppStorageDirs(ctx, id)
	if err != nil {
		return err
	}
	if err := aq.DeleteThreadAppDrafts(ctx, id); err != nil {
		return err
	}
	if err := aq.DeleteThreadApps(ctx, id); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	for _, dir := range dirs {
		_ = os.RemoveAll(dir)
	}
	return nil
}

func (s *Store) PatchThreadUserState(id string, patch storage.ThreadUserStatePatch) (storage.ThreadUserState, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	ctx := context.Background()
	current, err := s.loadSession(id)
	if err != nil {
		return storage.ThreadUserState{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return storage.ThreadUserState{}, err
	}
	defer tx.Rollback()
	q := threaddb.New(tx)
	if patch.RequireIdle {
		if running, err := q.IsSubtreeRunning(ctx, id); err != nil || running {
			return storage.ThreadUserState{}, cmp.Or(err, storage.ErrThreadRunning)
		}
	}
	if patch.Pinned != nil {
		current.Pinned = *patch.Pinned
		if err := q.SetPinned(ctx, threaddb.SetPinnedParams{ID: id, Pinned: boolInt(current.Pinned)}); err != nil {
			return storage.ThreadUserState{}, err
		}
	}
	if patch.Archived != nil {
		current.Archived = *patch.Archived
		if err := setArchived(ctx, q, id, current.Archived); err != nil {
			return storage.ThreadUserState{}, err
		}
	}
	head, err := q.ReadHistoryHead(ctx, id)
	if err != nil {
		return storage.ThreadUserState{}, err
	}
	params := threaddb.PatchLocalThreadUserStateParams{ID: id}
	switch {
	case patch.LastReadSeq != nil:
		params.LastReadSeq = max(0, *patch.LastReadSeq)
	case current.Archived || (patch.Unread != nil && !*patch.Unread):
		params.LastReadSeq = head
	}
	lastReadSeq, err := q.PatchLocalThreadUserState(ctx, params)
	if err != nil {
		return storage.ThreadUserState{}, err
	}
	unread := current.Unread
	switch {
	case current.Archived:
		unread = false
	case patch.Unread != nil && (*patch.Unread || patch.LastReadSeq == nil):
		unread = *patch.Unread
	case patch.LastReadSeq != nil && params.LastReadSeq > 0 && lastReadSeq >= head:
		unread = false
	}
	if unread != current.Unread {
		if err := q.SetThreadUnread(ctx, threaddb.SetThreadUnreadParams{ID: id, Unread: boolInt(unread)}); err != nil {
			return storage.ThreadUserState{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return storage.ThreadUserState{}, err
	}
	current.Unread = unread
	s.mirrorSession(current)
	return storage.ThreadUserState{
		ThreadID: id, UserID: storage.LocalWorkspaceID, Pinned: current.Pinned, Archived: current.Archived,
		Unread: unread, LastReadSeq: lastReadSeq,
	}, nil
}
