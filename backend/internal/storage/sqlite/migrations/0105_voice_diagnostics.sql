-- +goose Up
CREATE TABLE voice_diagnostics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  request_id TEXT NOT NULL DEFAULT '',
  user_turn_id TEXT NOT NULL DEFAULT '',
  event_id TEXT NOT NULL DEFAULT '',
  source_seq INTEGER NOT NULL DEFAULT 0,
  at_ms INTEGER NOT NULL,
  elapsed_ms REAL NOT NULL,
  provider_start_ms REAL,
  provider_end_ms REAL,
  detail TEXT NOT NULL DEFAULT '',
  recorded_at_ms INTEGER NOT NULL,
  UNIQUE(thread_id, call_id, record_id)
);

CREATE INDEX idx_voice_diagnostics_thread_call
ON voice_diagnostics(thread_id, call_id, recorded_at_ms DESC);

-- +goose Down
DROP INDEX idx_voice_diagnostics_thread_call;
DROP TABLE voice_diagnostics;
