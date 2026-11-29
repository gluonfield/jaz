-- +goose Up
CREATE TABLE thread_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  is_message INTEGER NOT NULL,
  source_seq INTEGER NOT NULL,
  UNIQUE (thread_id, is_message, source_seq)
);

CREATE INDEX thread_history_window ON thread_history(thread_id, seq);
CREATE INDEX thread_history_events ON thread_history(thread_id, seq) WHERE is_message = 0;

INSERT INTO thread_history(thread_id, is_message, source_seq)
SELECT thread_id, is_message, source_seq
FROM (
  SELECT thread_id, 1 AS is_message, seq AS source_seq,
    MAX(created_at_ms) OVER (PARTITION BY thread_id ORDER BY seq) AS at
  FROM messages
  UNION ALL
  SELECT thread_id, 0, seq,
    MAX(created_at_ms) OVER (PARTITION BY thread_id ORDER BY seq)
  FROM session_events
)
ORDER BY thread_id, at, is_message DESC, source_seq;

CREATE TABLE thread_history_heads (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL
);

INSERT INTO thread_history_heads(thread_id, seq)
SELECT thread_id, MAX(seq) FROM thread_history GROUP BY thread_id;

-- +goose StatementBegin
CREATE TRIGGER thread_history_message_insert AFTER INSERT ON messages
BEGIN
  INSERT INTO thread_history(thread_id, is_message, source_seq) VALUES (new.thread_id, 1, new.seq);
  INSERT INTO thread_history_heads(thread_id, seq) VALUES (new.thread_id, last_insert_rowid())
  ON CONFLICT(thread_id) DO UPDATE SET seq = excluded.seq;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER thread_history_message_delete AFTER DELETE ON messages
BEGIN
  DELETE FROM thread_history WHERE thread_id = old.thread_id AND is_message = 1 AND source_seq = old.seq;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER thread_history_event_insert AFTER INSERT ON session_events
BEGIN
  INSERT INTO thread_history(thread_id, is_message, source_seq) VALUES (new.thread_id, 0, new.seq);
  INSERT INTO thread_history_heads(thread_id, seq) VALUES (new.thread_id, last_insert_rowid())
  ON CONFLICT(thread_id) DO UPDATE SET seq = excluded.seq;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER thread_history_event_delete AFTER DELETE ON session_events
BEGIN
  DELETE FROM thread_history WHERE thread_id = old.thread_id AND is_message = 0 AND source_seq = old.seq;
END;
-- +goose StatementEnd

CREATE TABLE thread_creation_keys (
  workspace_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  opening_turn_id TEXT NOT NULL,
  PRIMARY KEY(workspace_id, actor_id, request_key)
);

CREATE TABLE thread_turn_receipts (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY(thread_id, request_key)
);

-- +goose Down
DROP TABLE thread_turn_receipts;
DROP TABLE thread_creation_keys;
DROP TRIGGER thread_history_event_delete;
DROP TRIGGER thread_history_event_insert;
DROP TRIGGER thread_history_message_delete;
DROP TRIGGER thread_history_message_insert;
DROP TABLE thread_history_heads;
DROP TABLE thread_history;
