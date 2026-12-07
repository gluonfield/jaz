package sqlite

import (
	"context"
	"database/sql"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/voicediagnostics"
)

func (s *Store) SaveVoiceDiagnostics(sessionID string, records ...storage.VoiceDiagnostic) error {
	if len(records) == 0 {
		return nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	now := time.Now().UTC()
	q := voicediagnostics.New(tx)
	for _, record := range records {
		recordedAt := record.RecordedAt
		if recordedAt.IsZero() {
			recordedAt = now
		}
		if err := q.UpsertVoiceDiagnostic(ctx, voicediagnostics.UpsertVoiceDiagnosticParams{
			ThreadID:        sessionID,
			CallID:          record.CallID,
			RecordID:        record.ID,
			Stage:           record.Stage,
			RequestID:       record.RequestID,
			UserTurnID:      record.UserTurnID,
			EventID:         record.EventID,
			SourceSeq:       record.SourceSeq,
			AtMs:            timeToMs(record.At),
			ElapsedMs:       record.ElapsedMS,
			ProviderStartMs: nullFloat64(record.ProviderStartMS),
			ProviderEndMs:   nullFloat64(record.ProviderEndMS),
			Detail:          record.Detail,
			RecordedAtMs:    timeToMs(recordedAt),
		}); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) LoadVoiceDiagnostics(sessionID string) ([]storage.VoiceDiagnostic, error) {
	rows, err := voicediagnostics.New(s.db).ListVoiceDiagnostics(context.Background(), sessionID)
	if err != nil {
		return nil, err
	}
	records := make([]storage.VoiceDiagnostic, 0, len(rows))
	for _, row := range rows {
		records = append(records, storage.VoiceDiagnostic{
			ID:              row.RecordID,
			CallID:          row.CallID,
			Stage:           row.Stage,
			RequestID:       row.RequestID,
			UserTurnID:      row.UserTurnID,
			EventID:         row.EventID,
			SourceSeq:       row.SourceSeq,
			At:              msToTime(row.AtMs),
			ElapsedMS:       row.ElapsedMs,
			ProviderStartMS: float64Ptr(row.ProviderStartMs),
			ProviderEndMS:   float64Ptr(row.ProviderEndMs),
			Detail:          row.Detail,
			RecordedAt:      msToTime(row.RecordedAtMs),
		})
	}
	return records, nil
}

func nullFloat64(value *float64) sql.NullFloat64 {
	if value == nil {
		return sql.NullFloat64{}
	}
	return sql.NullFloat64{Float64: *value, Valid: true}
}

func float64Ptr(value sql.NullFloat64) *float64 {
	if !value.Valid {
		return nil
	}
	v := value.Float64
	return &v
}
