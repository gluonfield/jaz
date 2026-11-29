package storage

import "time"

type VoiceDiagnostic struct {
	ID              string    `json:"id"`
	CallID          string    `json:"call_id"`
	Stage           string    `json:"stage"`
	RequestID       string    `json:"request_id,omitempty"`
	UserTurnID      string    `json:"user_turn_id,omitempty"`
	EventID         string    `json:"event_id,omitempty"`
	SourceSeq       int64     `json:"source_seq,omitempty"`
	At              time.Time `json:"at"`
	ElapsedMS       float64   `json:"elapsed_ms"`
	ProviderStartMS *float64  `json:"provider_start_ms,omitempty"`
	ProviderEndMS   *float64  `json:"provider_end_ms,omitempty"`
	Detail          string    `json:"detail,omitempty"`
	RecordedAt      time.Time `json:"recorded_at,omitempty"`
}

type VoiceDiagnosticStore interface {
	SaveVoiceDiagnostics(sessionID string, records ...VoiceDiagnostic) error
	LoadVoiceDiagnostics(sessionID string) ([]VoiceDiagnostic, error)
}
