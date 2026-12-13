-- +goose Up
CREATE TABLE pending_sends (
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (thread_id, turn_id),
  UNIQUE (thread_id, seq),
  FOREIGN KEY (thread_id, seq) REFERENCES messages(thread_id, seq) ON DELETE CASCADE
);

-- +goose Down
DROP TABLE pending_sends;
