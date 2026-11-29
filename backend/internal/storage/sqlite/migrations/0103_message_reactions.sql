-- +goose Up
CREATE TABLE message_reactions (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  PRIMARY KEY (thread_id, message_id, emoji)
);

-- +goose Down
DROP TABLE message_reactions;
