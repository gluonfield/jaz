-- +goose Up
ALTER TABLE threads ADD COLUMN space_id TEXT;

-- +goose Down
ALTER TABLE threads DROP COLUMN space_id;
