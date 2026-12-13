-- +goose Up
ALTER TABLE thread_turn_receipts ADD COLUMN cloud_steer BOOLEAN NOT NULL DEFAULT FALSE;

-- +goose Down
ALTER TABLE thread_turn_receipts DROP COLUMN cloud_steer;
