-- +goose Up
ALTER TABLE cloud_thread_events ADD COLUMN projection_key TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE cloud_thread_events DROP COLUMN projection_key;
