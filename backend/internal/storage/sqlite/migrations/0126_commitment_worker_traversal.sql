-- +goose Up
DROP VIEW bot_commitment_workers;
CREATE VIEW bot_commitment_workers AS
WITH RECURSIVE work AS (
  SELECT commitment_id, id AS linked, thread_id FROM bot_commitment_threads
  UNION
  SELECT w.commitment_id, w.linked, t.id FROM threads t INDEXED BY idx_threads_parent_updated
  JOIN work w ON t.parent_id = w.thread_id
  JOIN bot_commitments c ON c.id = w.commitment_id
  WHERE t.source_type = 'bot_worker' AND t.source_id = c.bot_id
)
SELECT * FROM work;

-- +goose Down
DROP VIEW bot_commitment_workers;
CREATE VIEW bot_commitment_workers AS
WITH RECURSIVE work AS (
  SELECT commitment_id, id AS linked, thread_id FROM bot_commitment_threads
  UNION
  SELECT w.commitment_id, w.linked, t.id FROM threads t
  JOIN work w ON t.parent_id = w.thread_id
  JOIN bot_commitments c ON c.id = w.commitment_id
  WHERE t.source_type = 'bot_worker' AND t.source_id = c.bot_id
)
SELECT * FROM work;
