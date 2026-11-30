-- +goose Up
CREATE VIEW transcript_window AS
SELECT h.thread_id, h.seq, CAST(
  COALESCE(length(CAST(m.content AS BLOB)), 0) +
  COALESCE(length(CAST(m.blocks AS BLOB)), 0) +
  COALESCE(length(CAST(m.reasoning AS BLOB)), 0) +
  COALESCE(length(CAST(e.content AS BLOB)), 0) +
  COALESCE(length(CAST(e.acp AS BLOB)), 0) +
  COALESCE(length(CAST(e.plan AS BLOB)), 0) +
  COALESCE(length(CAST(e.permission AS BLOB)), 0)
AS INTEGER) AS bytes,
CAST(COALESCE(
  (m.role = 'user' AND m.from_user = 1)
  OR e.type IN ('room_message', 'voice_message', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch', 'side_chat_message', 'goal_update', 'goal_clear')
  OR (e.type = 'bot_activity' AND json_extract(CASE WHEN json_valid(e.content) THEN e.content END, '$.kind') NOT IN ('message_sent', 'file_changed', 'file_edited')), 0)
AS INTEGER) AS chat_visible
FROM thread_history h
LEFT JOIN messages m ON h.is_message = 1 AND m.thread_id = h.thread_id AND m.seq = h.source_seq
LEFT JOIN session_events e ON h.is_message = 0 AND e.thread_id = h.thread_id AND e.seq = h.source_seq;

-- +goose Down
DROP VIEW transcript_window;
