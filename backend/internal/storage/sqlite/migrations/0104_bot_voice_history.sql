-- +goose Up
DROP INDEX idx_session_events_chat;
DROP INDEX idx_session_events_chat_entries;
CREATE INDEX idx_session_events_chat ON session_events(thread_id, seq DESC)
WHERE type IN ('acp', 'room_message', 'voice_message', 'bot_activity', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch');
CREATE INDEX idx_session_events_chat_entries ON session_events(thread_id, seq DESC)
WHERE type IN ('room_message', 'voice_message', 'mcp_app', 'artifact', 'permission_request', 'loop_created', 'agent_switch')
  OR (type = 'bot_activity' AND json_extract(CASE WHEN json_valid(content) THEN content END, '$.kind') = 'unreachable');
CREATE INDEX idx_session_events_bot_conversation ON session_events(thread_id, seq DESC)
WHERE type IN ('room_message', 'voice_message');
CREATE INDEX idx_session_events_bot_tools ON session_events(thread_id, seq DESC)
WHERE type = 'acp' AND json_extract(CASE WHEN json_valid(acp) THEN acp END, '$.id') = thread_id
  AND json_array_length(CASE WHEN json_valid(acp) THEN acp END, '$.tool_calls') > 0;

-- +goose Down
DROP INDEX idx_session_events_bot_tools;
DROP INDEX idx_session_events_bot_conversation;
DROP INDEX idx_session_events_chat;
DROP INDEX idx_session_events_chat_entries;
CREATE INDEX idx_session_events_chat ON session_events(thread_id, seq DESC)
WHERE type IN ('acp', 'room_message', 'bot_activity', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch');
CREATE INDEX idx_session_events_chat_entries ON session_events(thread_id, seq DESC)
WHERE type IN ('room_message', 'mcp_app', 'artifact', 'permission_request', 'loop_created', 'agent_switch')
  OR (type = 'bot_activity' AND json_extract(CASE WHEN json_valid(content) THEN content END, '$.kind') = 'unreachable');
