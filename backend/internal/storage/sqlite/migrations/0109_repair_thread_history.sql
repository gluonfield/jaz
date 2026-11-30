-- +goose Up
DELETE FROM thread_history;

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

INSERT INTO thread_history_heads(thread_id, seq)
SELECT thread_id, MAX(seq) FROM thread_history GROUP BY thread_id
ON CONFLICT(thread_id) DO UPDATE SET seq = MAX(thread_history_heads.seq, excluded.seq);

UPDATE threads
SET transcript_revision = transcript_revision + 1
WHERE id IN (SELECT DISTINCT thread_id FROM thread_history);

-- +goose Down
SELECT 1;
