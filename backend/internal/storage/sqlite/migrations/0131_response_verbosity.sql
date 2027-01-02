-- +goose Up
ALTER TABLE threads ADD COLUMN response_verbosity TEXT NOT NULL DEFAULT 'concise'
    CHECK (response_verbosity IN ('concise', 'balanced', 'detailed'));

-- +goose Down
ALTER TABLE threads DROP COLUMN response_verbosity;
