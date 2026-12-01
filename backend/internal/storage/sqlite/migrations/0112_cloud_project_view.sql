-- +goose Up
ALTER TABLE cloud_spaces ADD COLUMN view_json TEXT NOT NULL DEFAULT '{}';

-- +goose Down
ALTER TABLE cloud_spaces DROP COLUMN view_json;
