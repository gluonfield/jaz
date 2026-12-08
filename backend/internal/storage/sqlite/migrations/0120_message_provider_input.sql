-- +goose Up
ALTER TABLE messages ADD COLUMN provider_input BLOB;

-- +goose Down
ALTER TABLE messages DROP COLUMN provider_input;
