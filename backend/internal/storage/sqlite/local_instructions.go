package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/localinstructions"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/settingsdb"
)

var _ storage.LocalInstructionStore = (*Store)(nil)

func (s *Store) GetLocalInstruction(ctx context.Context, scope, scopeID, kind string) (storage.LocalInstruction, bool, error) {
	row, err := localinstructions.New(s.db).GetLocalInstruction(ctx, localinstructions.GetLocalInstructionParams{
		Scope:   scope,
		ScopeID: scopeID,
		Kind:    kind,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return storage.LocalInstruction{}, false, nil
	}
	if err != nil {
		return storage.LocalInstruction{}, false, err
	}
	return localInstructionFromRow(row), true, nil
}

func (s *Store) ImportLocalInstructions(ctx context.Context, migration string, docs []storage.LocalInstructionImport) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, item := range docs {
		_, conflict, err := saveLocalInstruction(ctx, tx, item.Document, item.ExpectedVersion)
		if err != nil {
			return err
		}
		if conflict && item.ExpectedVersion != "" {
			return errors.New("instructions changed during import")
		}
	}
	now := time.Now().UnixMilli()
	if err := settingsdb.New(tx).UpsertSetting(ctx, settingsdb.UpsertSettingParams{
		Namespace: "migrations", Key: migration, ValueJson: "true", CreatedAtMs: now, UpdatedAtMs: now,
	}); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) SaveLocalInstruction(ctx context.Context, doc storage.LocalInstruction, expectedVersion string, events ...sessionevents.Event) (storage.LocalInstruction, bool, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return storage.LocalInstruction{}, false, err
	}
	defer tx.Rollback()
	saved, conflict, err := saveLocalInstruction(ctx, tx, doc, expectedVersion)
	if err != nil || conflict {
		return saved, conflict, err
	}
	var pending bool
	if len(events) > 0 {
		pending, err = appendSessionEventsIn(ctx, tx, doc.ScopeID, doc.UpdatedAt, false, "", events, nil, nil)
		if err != nil {
			return storage.LocalInstruction{}, false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return storage.LocalInstruction{}, false, err
	}
	if pending {
		s.notifySessionEventCompaction()
	}
	return saved, false, nil
}

func saveLocalInstruction(ctx context.Context, tx *sql.Tx, doc storage.LocalInstruction, expectedVersion string) (storage.LocalInstruction, bool, error) {
	q := localinstructions.New(tx)
	existing, err := q.GetLocalInstruction(ctx, localinstructions.GetLocalInstructionParams{
		Scope:   doc.Scope,
		ScopeID: doc.ScopeID,
		Kind:    doc.Kind,
	})
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if expectedVersion != "" {
			return storage.LocalInstruction{Scope: doc.Scope, ScopeID: doc.ScopeID, Kind: doc.Kind}, true, nil
		}
	case err != nil:
		return storage.LocalInstruction{}, false, err
	case existing.Version != expectedVersion:
		return localInstructionFromRow(existing), true, nil
	}
	return doc, false, upsertLocalInstruction(ctx, tx, doc)
}

func upsertLocalInstruction(ctx context.Context, tx *sql.Tx, doc storage.LocalInstruction) error {
	return localinstructions.New(tx).UpsertLocalInstruction(ctx, localinstructions.UpsertLocalInstructionParams{
		Scope:       doc.Scope,
		ScopeID:     doc.ScopeID,
		Kind:        doc.Kind,
		BodyMd:      doc.BodyMD,
		Version:     doc.Version,
		UpdatedAtMs: timeToMs(doc.UpdatedAt),
		Origin:      doc.Origin,
	})
}

func localInstructionFromRow(row localinstructions.LocalInstruction) storage.LocalInstruction {
	return storage.LocalInstruction{
		Scope:     row.Scope,
		ScopeID:   row.ScopeID,
		Kind:      row.Kind,
		BodyMD:    row.BodyMd,
		Version:   row.Version,
		UpdatedAt: msToTime(row.UpdatedAtMs),
		Origin:    row.Origin,
	}
}
