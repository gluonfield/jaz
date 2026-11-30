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
  AND (NOT sqlc.arg(chat_only)
    OR (m.role = 'user' AND m.from_user = 1)
    OR e.type IN ('room_message', 'voice_message', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch', 'side_chat_message', 'goal_update', 'goal_clear')
    OR (e.type = 'bot_activity' AND json_extract(CASE WHEN json_valid(e.content) THEN e.content END, '$.kind') NOT IN ('message_sent', 'file_changed', 'file_edited')))
ORDER BY h.seq DESC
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
ORDER BY e.seq DESC LIMIT 1;

-- name: CanonicalHistoryEvents :many
SELECT e.thread_id, h.seq, h.source_seq, e.projection_key, e.projection_op, e.type, e.content, e.acp, e.plan, e.permission, e.created_at_ms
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
