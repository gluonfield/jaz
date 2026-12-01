-- +goose Up
ALTER TABLE loops ADD COLUMN space_id TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE loops DROP COLUMN space_id;
