-- +goose Up
CREATE TABLE swarms (
  thread_id TEXT PRIMARY KEY NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  head_seq INTEGER NOT NULL,
  progress_at INTEGER NOT NULL,
  alerted BOOLEAN NOT NULL
);

CREATE TABLE swarm_members (
  thread_id TEXT PRIMARY KEY NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  swarm_id TEXT NOT NULL REFERENCES swarms(thread_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'working', 'stopped', 'killed')),
  managed_checkout BOOLEAN NOT NULL,
  UNIQUE (swarm_id, name)
);

CREATE TABLE swarm_cursors (
  thread_id TEXT PRIMARY KEY NOT NULL REFERENCES swarm_members(thread_id) ON DELETE CASCADE,
  last_read_seq INTEGER NOT NULL,
  last_nudged_seq INTEGER NOT NULL,
  pending_seq INTEGER NOT NULL,
  wait_since INTEGER NOT NULL
);

CREATE TABLE swarm_messages (
  swarm_id TEXT NOT NULL REFERENCES swarms(thread_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  body BLOB NOT NULL,
  PRIMARY KEY (swarm_id, seq)
) WITHOUT ROWID;

CREATE TABLE swarm_plans (
  swarm_id TEXT PRIMARY KEY NOT NULL REFERENCES swarms(thread_id) ON DELETE CASCADE,
  body BLOB NOT NULL
);

CREATE TABLE swarm_screenshots (
  swarm_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  item_index INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (swarm_id, seq, item_index),
  FOREIGN KEY (swarm_id, seq) REFERENCES swarm_messages(swarm_id, seq) ON DELETE CASCADE
) WITHOUT ROWID;

-- +goose Down
DROP TABLE swarm_screenshots;
DROP TABLE swarm_plans;
DROP TABLE swarm_messages;
DROP TABLE swarm_cursors;
DROP TABLE swarm_members;
DROP TABLE swarms;
