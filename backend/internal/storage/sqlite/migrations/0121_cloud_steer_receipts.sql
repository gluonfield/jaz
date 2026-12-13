-- +goose Up
ALTER TABLE thread_turn_receipts ADD COLUMN cloud_steer BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE thread_turn_receipts ADD COLUMN alias_of TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE thread_turn_receipts DROP COLUMN alias_of;
ALTER TABLE thread_turn_receipts DROP COLUMN cloud_steer;
