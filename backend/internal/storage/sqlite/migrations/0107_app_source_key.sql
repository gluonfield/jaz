-- +goose Up
ALTER TABLE apps ADD COLUMN source_key TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX idx_apps_source ON apps (workspace_id, source_thread_id, source_key) WHERE source_key <> '' AND status = 'active';

-- +goose Down
DROP INDEX idx_apps_source;
ALTER TABLE apps DROP COLUMN source_key;
