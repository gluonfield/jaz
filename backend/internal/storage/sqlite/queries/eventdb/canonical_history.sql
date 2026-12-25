-- name: CanonicalHistoryHead :one
SELECT CAST(COALESCE((SELECT seq FROM thread_history_heads WHERE thread_id = sqlc.arg(thread_id)), 0) AS INTEGER);

-- name: CanonicalHistoryWindow :many
SELECT w.* FROM transcript_window w
WHERE w.thread_id = sqlc.arg(thread_id) AND w.seq < sqlc.arg(before_seq)
  AND (NOT sqlc.arg(chat_only) OR chat_visible = 1 OR EXISTS (
    SELECT 1 FROM bot_artifact_calls a WHERE a.thread_id = w.thread_id AND a.history_seq = w.seq
  ))
ORDER BY seq DESC
LIMIT sqlc.arg(limit_count);

-- name: CanonicalHistoryDelta :many
SELECT w.* FROM transcript_window w
WHERE w.thread_id = sqlc.arg(thread_id) AND w.seq > sqlc.arg(after_seq)
  AND (NOT sqlc.arg(chat_only) OR chat_visible = 1 OR EXISTS (
    SELECT 1 FROM bot_artifact_calls a WHERE a.thread_id = w.thread_id AND a.history_seq = w.seq
  ))
ORDER BY seq
LIMIT sqlc.arg(limit_count);

-- name: CanonicalBotStatus :one
SELECT h.seq, CAST(
  LENGTH(CAST(e.content AS BLOB)) +
  COALESCE(LENGTH(CAST(e.acp AS BLOB)), 0) +
  COALESCE(LENGTH(CAST(e.plan AS BLOB)), 0) +
  COALESCE(LENGTH(CAST(e.permission AS BLOB)), 0)
AS INTEGER) AS bytes
FROM session_events e
JOIN thread_history h ON h.thread_id = e.thread_id AND h.source_seq = e.seq AND h.is_message = 0
WHERE e.thread_id = sqlc.arg(thread_id) AND e.type = 'acp'
  AND json_extract(CASE WHEN json_valid(e.acp) THEN e.acp END, '$.id') = e.thread_id
  AND h.seq > sqlc.arg(after_seq) AND h.seq <= sqlc.arg(through_seq)
ORDER BY e.seq DESC LIMIT 1;

-- name: CanonicalHistoryEvents :many
SELECT e.thread_id, h.seq, h.source_seq, e.projection_key, e.projection_op, e.type, e.content, e.acp, e.plan, e.permission, e.created_at_ms,
  CAST(EXISTS (SELECT 1 FROM bot_artifact_calls a WHERE a.thread_id = e.thread_id AND a.seq = e.seq) AS INTEGER) AS artifact_call
FROM thread_history h
JOIN session_events e ON e.thread_id = h.thread_id AND e.seq = h.source_seq
WHERE h.thread_id = sqlc.arg(thread_id) AND h.is_message = 0
  AND h.seq IN (sqlc.slice('seqs'))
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

-- name: HasCanonicalMessagesInRange :one
SELECT EXISTS (
  SELECT 1
  FROM thread_history
  WHERE thread_id = sqlc.arg(thread_id)
    AND is_message = 1
    AND seq > sqlc.arg(after_seq)
    AND seq <= sqlc.arg(head_seq)
);
