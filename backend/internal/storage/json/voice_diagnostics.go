package jsonstore

import (
	"bytes"
	stdjson "encoding/json"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Store) SaveVoiceDiagnostics(sessionID string, records ...storage.VoiceDiagnostic) error {
	if len(records) == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.EnsureSession(sessionID); err != nil {
		return err
	}
	existing, err := s.loadVoiceDiagnostics(sessionID)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	index := make(map[[2]string]int, len(existing))
	for i, record := range existing {
		index[[2]string{record.CallID, record.ID}] = i
	}
	for _, record := range records {
		if record.RecordedAt.IsZero() {
			record.RecordedAt = now
		}
		key := [2]string{record.CallID, record.ID}
		if i, ok := index[key]; ok {
			existing[i] = record
		} else {
			index[key] = len(existing)
			existing = append(existing, record)
		}
	}
	var buf bytes.Buffer
	enc := stdjson.NewEncoder(&buf)
	for _, record := range existing {
		if err := enc.Encode(record); err != nil {
			return err
		}
	}
	return os.WriteFile(filepath.Join(s.sessionDir(sessionID), "voice_diagnostics.jsonl"), buf.Bytes(), 0o644)
}

func (s *Store) LoadVoiceDiagnostics(sessionID string) ([]storage.VoiceDiagnostic, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadVoiceDiagnostics(sessionID)
}

func (s *Store) loadVoiceDiagnostics(sessionID string) ([]storage.VoiceDiagnostic, error) {
	data, err := os.ReadFile(filepath.Join(s.sessionDir(sessionID), "voice_diagnostics.jsonl"))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	dec := stdjson.NewDecoder(bytes.NewReader(data))
	var records []storage.VoiceDiagnostic
	for {
		var record storage.VoiceDiagnostic
		if err := dec.Decode(&record); err != nil {
			if err == io.EOF {
				return records, nil
			}
			return nil, err
		}
		records = append(records, record)
	}
}
