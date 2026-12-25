-- +goose Up
CREATE INDEX idx_session_events_artifact_calls ON session_events(thread_id, seq DESC)
WHERE type = 'acp_tool' AND instr(acp, 'create_artifact') > 0;

CREATE VIEW bot_artifact_calls AS
WITH calls AS (
  SELECT e.*, h.seq AS history_seq, json_extract(e.acp, '$.tool_calls[0]') AS call,
    COALESCE(json_extract(e.acp, '$.tool_calls[0].mcp.server_id'), json_extract(e.acp, '$.tool_calls[0].raw_input.server')) AS server
  FROM session_events e
  JOIN threads t ON t.id = e.thread_id
  JOIN thread_history h ON h.thread_id = e.thread_id AND h.is_message = 0 AND h.source_seq = e.seq
  WHERE t.source_type = 'bot' AND e.type = 'acp_tool' AND instr(e.acp, 'create_artifact') > 0
    AND json_valid(e.acp)
    AND json_extract(e.acp, '$.id') = e.thread_id
    AND json_array_length(e.acp, '$.tool_calls') = 1
), named AS (
  SELECT calls.*,
    COALESCE(NULLIF(json_extract(call, '$.tool_name'), ''),
      CASE WHEN server = 'jaztools' THEN COALESCE(json_extract(call, '$.mcp.tool'), json_extract(call, '$.raw_input.tool')) END,
      json_extract(call, '$.title')) AS name
  FROM calls
  WHERE json_extract(call, '$.status') = 'completed'
    AND json_extract(call, '$.raw_output') IS NOT NULL
    AND (server IS NULL OR server = 'jaztools')
)
SELECT * FROM named
WHERE name IN ('create_artifact', 'MCP Tool create_artifact', 'jaztools: create_artifact',
    'mcp__jaztools__create_artifact', 'mcp_jaztools_create_artifact', 'jaztools.create_artifact', 'mcp.jaztools.create_artifact')
   OR (name IN ('call_tool', 'MCP Tool call_tool', 'jaztools: call_tool',
        'mcp__jaztools__call_tool', 'mcp_jaztools_call_tool', 'jaztools.call_tool', 'mcp.jaztools.call_tool')
       AND COALESCE(json_extract(call, '$.raw_input.name'), json_extract(call, '$.raw_input.arguments.name')) = 'create_artifact');

CREATE VIEW bot_chat_entries AS
SELECT thread_id, seq, projection_key FROM session_events
WHERE type IN ('room_message', 'voice_message', 'mcp_app', 'artifact', 'permission_request', 'loop_created', 'agent_switch')
  OR (type = 'bot_activity' AND json_extract(CASE WHEN json_valid(content) THEN content END, '$.kind') = 'unreachable')
UNION ALL
SELECT thread_id, seq, projection_key FROM bot_artifact_calls;

CREATE VIEW bot_chat_events AS
SELECT thread_id, seq, projection_key, projection_op, type, content, acp, plan, permission, created_at_ms FROM session_events
WHERE type IN ('acp', 'room_message', 'voice_message', 'bot_activity', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch')
UNION ALL
SELECT thread_id, seq, projection_key, projection_op, type, content, acp, plan, permission, created_at_ms FROM bot_artifact_calls;

UPDATE threads SET transcript_revision = transcript_revision + 1
WHERE source_type = 'bot';

-- +goose Down
DROP VIEW bot_chat_events;
DROP VIEW bot_chat_entries;
DROP VIEW bot_artifact_calls;
DROP INDEX idx_session_events_artifact_calls;
