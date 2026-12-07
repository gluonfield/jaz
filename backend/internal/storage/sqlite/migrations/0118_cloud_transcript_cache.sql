-- +goose Up
DROP TABLE cloud_thread_events;
DROP TRIGGER delete_cloud_history_pages;
ALTER TABLE cloud_history_pages RENAME TO previous_cloud_history_pages;
CREATE TABLE cloud_history_pages (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  after_seq INTEGER NOT NULL,
  replay_cursor INTEGER NOT NULL,
  history_revision INTEGER NOT NULL,
  body BLOB NOT NULL,
  PRIMARY KEY (account_id, thread_id, history_revision, replay_cursor)
);
INSERT OR IGNORE INTO cloud_history_pages
SELECT account_id, thread_id, after_seq, replay_cursor, history_revision, body
FROM previous_cloud_history_pages
WHERE replay_cursor > after_seq
ORDER BY after_seq;
DROP TABLE previous_cloud_history_pages;
-- +goose StatementBegin
CREATE TRIGGER delete_cloud_history_pages AFTER DELETE ON cloud_threads BEGIN
  DELETE FROM cloud_history_pages WHERE account_id = OLD.account_id AND thread_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER delete_cloud_history_pages;
ALTER TABLE cloud_history_pages RENAME TO previous_cloud_history_pages;
CREATE TABLE cloud_history_pages (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  after_seq INTEGER NOT NULL,
  replay_cursor INTEGER NOT NULL,
  history_revision INTEGER NOT NULL,
  body BLOB NOT NULL,
  PRIMARY KEY (account_id, thread_id, after_seq)
);
INSERT OR IGNORE INTO cloud_history_pages
SELECT account_id, thread_id, after_seq, replay_cursor, history_revision, body
FROM previous_cloud_history_pages
ORDER BY history_revision DESC, replay_cursor DESC;
DROP TABLE previous_cloud_history_pages;
-- +goose StatementBegin
CREATE TRIGGER delete_cloud_history_pages AFTER DELETE ON cloud_threads BEGIN
  DELETE FROM cloud_history_pages WHERE account_id = OLD.account_id AND thread_id = OLD.id;
END;
-- +goose StatementEnd
CREATE TABLE cloud_thread_events (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  org_id TEXT NOT NULL,
  turn_epoch INTEGER NOT NULL DEFAULT 0,
  actor_user_id TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL,
  projection_key TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (account_id, thread_id, seq),
  FOREIGN KEY (account_id, thread_id) REFERENCES cloud_threads(account_id, id) ON DELETE CASCADE
);
