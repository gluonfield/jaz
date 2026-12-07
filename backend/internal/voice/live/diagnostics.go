package live

import (
	"fmt"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

type Diagnostic = storage.VoiceDiagnostic

func (s *Transcript) Record(sessionID string, records []Diagnostic) error {
	if len(records) == 0 || len(records) > 32 {
		return fmt.Errorf("%w: expected 1–32 voice diagnostics", ErrInput)
	}
	if _, err := s.store.LoadSession(sessionID); err != nil {
		return err
	}
	for _, record := range records {
		if record.ID == "" || record.CallID == "" || record.Stage == "" || record.At.IsZero() || record.ElapsedMS < 0 || record.SourceSeq < 0 || len(record.ID) > 128 || len(record.CallID) > 128 || len(record.Stage) > 64 || len(record.RequestID) > 128 || len(record.UserTurnID) > 128 || len(record.EventID) > 128 || len(record.Detail) > 512 {
			return fmt.Errorf("%w: invalid voice diagnostic", ErrInput)
		}
	}
	return s.store.SaveVoiceDiagnostics(sessionID, records...)
}
