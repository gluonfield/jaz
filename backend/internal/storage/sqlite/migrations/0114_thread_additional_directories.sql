-- +goose Up
ALTER TABLE threads ADD COLUMN additional_directories TEXT;

-- +goose Down
ALTER TABLE threads DROP COLUMN additional_directories;
