-- name: CanonicalHistoryHead :one
SELECT CAST(COALESCE((SELECT seq FROM thread_history_heads WHERE thread_id = sqlc.arg(thread_id)), 0) AS INTEGER);

-- name: CanonicalHistoryWindow :many
SELECT h.seq, CAST(
  COALESCE(length(CAST(m.content AS BLOB)) + length(CAST(m.blocks AS BLOB)), 0) +
  COALESCE(length(CAST(m.reasoning AS BLOB)), 0) +
  COALESCE(length(CAST(e.content AS BLOB)), 0) +
  COALESCE(length(CAST(e.acp AS BLOB)), 0) +
  COALESCE(length(CAST(e.plan AS BLOB)), 0) +
  COALESCE(length(CAST(e.permission AS BLOB)), 0)
AS INTEGER) AS bytes
FROM thread_history h
LEFT JOIN messages m ON h.is_message = 1 AND m.thread_id = h.thread_id AND m.seq = h.source_seq
LEFT JOIN session_events e ON h.is_message = 0 AND e.thread_id = h.thread_id AND e.seq = h.source_seq
WHERE h.thread_id = sqlc.arg(thread_id) AND h.seq < sqlc.arg(before_seq)
ORDER BY h.seq DESC
LIMIT sqlc.arg(limit_count);

-- name: CanonicalHistoryEvents :many
SELECT e.thread_id, h.seq, h.source_seq, e.projection_key, e.projection_op, e.type, e.content, e.acp, e.plan, e.permission, e.created_at_ms
FROM thread_history h
JOIN session_events e ON e.thread_id = h.thread_id AND e.seq = h.source_seq
WHERE h.thread_id = sqlc.arg(thread_id) AND h.is_message = 0
  AND h.seq > sqlc.arg(after_seq) AND h.seq <= sqlc.arg(end_seq)
ORDER BY h.seq;

-- name: CanonicalReplayWindow :many
SELECT h.seq, CAST(
  COALESCE(length(CAST(e.content AS BLOB)), 0) +
  COALESCE(length(CAST(e.acp AS BLOB)), 0) +
  COALESCE(length(CAST(e.plan AS BLOB)), 0) +
  COALESCE(length(CAST(e.permission AS BLOB)), 0)
AS INTEGER) AS bytes
FROM thread_history h
JOIN session_events e ON e.thread_id = h.thread_id AND e.seq = h.source_seq
WHERE h.thread_id = sqlc.arg(thread_id) AND h.is_message = 0
  AND h.seq > sqlc.arg(after_seq) AND h.seq <= sqlc.arg(head_seq)
ORDER BY h.seq
LIMIT 128;
