-- +goose Up
CREATE TABLE cloud_history_pages (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  after_seq INTEGER NOT NULL,
  replay_cursor INTEGER NOT NULL,
  history_revision INTEGER NOT NULL,
  body BLOB NOT NULL,
  PRIMARY KEY (account_id, thread_id, after_seq)
);

-- +goose StatementBegin
CREATE TRIGGER delete_cloud_history_pages AFTER DELETE ON cloud_threads BEGIN
  DELETE FROM cloud_history_pages WHERE account_id = OLD.account_id AND thread_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER delete_cloud_history_pages;
DROP TABLE cloud_history_pages;
