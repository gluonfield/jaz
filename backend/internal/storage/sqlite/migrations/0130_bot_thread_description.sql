-- +goose Up
ALTER TABLE threads ADD COLUMN description TEXT NOT NULL DEFAULT '';

CREATE INDEX idx_bot_artifacts ON apps (source_thread_id, updated_at_ms DESC, id DESC) WHERE status = 'active' AND kind = 'artifact';
CREATE INDEX idx_bot_widgets ON session_events (thread_id, created_at_ms DESC, seq DESC) WHERE type = 'artifact';

-- +goose Down
DROP INDEX idx_bot_widgets;
DROP INDEX idx_bot_artifacts;
ALTER TABLE threads DROP COLUMN description;
