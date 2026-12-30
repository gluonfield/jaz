-- +goose Up
ALTER TABLE apps ADD COLUMN in_library BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE apps SET in_library = TRUE;
ALTER TABLE app_drafts ADD COLUMN thread_scoped BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE app_drafts ADD COLUMN source_key TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_apps_thread_previews ON apps (source_thread_id) WHERE NOT in_library;

-- +goose Down
DROP INDEX idx_apps_thread_previews;
ALTER TABLE app_drafts DROP COLUMN source_key;
ALTER TABLE app_drafts DROP COLUMN thread_scoped;
ALTER TABLE apps DROP COLUMN in_library;
