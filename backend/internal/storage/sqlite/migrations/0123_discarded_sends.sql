-- +goose Up
ALTER TABLE thread_turn_receipts ADD COLUMN discarded BOOLEAN NOT NULL DEFAULT FALSE;

-- +goose Down
ALTER TABLE thread_turn_receipts DROP COLUMN discarded;
