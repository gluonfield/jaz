-- +goose Up
CREATE TABLE IF NOT EXISTS local_thread_user_state (
  thread_id TEXT PRIMARY KEY NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  last_read_seq INTEGER NOT NULL,
  personal_sources_enabled INTEGER
);
