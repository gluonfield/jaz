-- +goose Up
CREATE INDEX idx_session_events_artifact_calls ON session_events(thread_id, seq DESC)
WHERE type = 'acp_tool' AND (instr(acp, 'app_id') > 0 OR instr(acp, 'draft_id') > 0);

-- Millisecond ties are ambiguous. Private or unknown provenance wins.
CREATE VIEW artifact_chat_visibility AS
SELECT origin.thread_id, origin.seq,
  CAST(CASE
    WHEN origin.type = 'artifact' AND json_type(origin.content, '$.presented') IS NOT NULL
      THEN COALESCE(json_extract(origin.content, '$.presented'), 0)
    ELSE COALESCE((
      SELECT visible FROM (
        SELECT m.created_at_ms, m.from_user = 1 AND m.created_at_ms < origin.created_at_ms AS visible
        FROM messages m
        WHERE m.thread_id = origin.thread_id AND m.role = 'user' AND m.created_at_ms <= origin.created_at_ms
        UNION ALL
        SELECT e.created_at_ms, COALESCE(json_extract(e.content, '$.kind') = 'routine', 0)
        FROM session_events e
        WHERE e.thread_id = origin.thread_id AND e.type = 'bot_activity'
          AND e.seq < origin.seq AND e.created_at_ms <= origin.created_at_ms
          AND COALESCE(json_extract(e.content, '$.kind'), '') NOT IN ('message_sent', 'file_changed', 'file_edited')
      ) ORDER BY created_at_ms DESC, visible LIMIT 1
    ), 0)
  END AS INTEGER) AS visible
FROM session_events origin
WHERE origin.type IN ('artifact', 'acp_tool');

CREATE VIEW bot_artifact_calls AS
WITH prefixes(prefix) AS (
  VALUES (''), ('MCP Tool '), ('jaztools: '), ('mcp__jaztools__'), ('mcp_jaztools_'), ('jaztools.'), ('mcp.jaztools.')
), tools(tool) AS (
  VALUES ('create_artifact'), ('publish_app'), ('prepare_app_draft')
), names(name) AS (
  SELECT prefix || tool FROM prefixes CROSS JOIN tools
), calls AS (
  SELECT e.*, h.seq AS history_seq, json_extract(e.acp, '$.tool_calls[0]') AS call,
    COALESCE(json_extract(e.acp, '$.tool_calls[0].mcp.server_id'), json_extract(e.acp, '$.tool_calls[0].raw_input.server')) AS server
  FROM session_events e
  JOIN threads t ON t.id = e.thread_id
  JOIN thread_history h ON h.thread_id = e.thread_id AND h.is_message = 0 AND h.source_seq = e.seq
  WHERE t.source_type = 'bot' AND e.type = 'acp_tool'
    AND (instr(e.acp, 'app_id') > 0 OR instr(e.acp, 'draft_id') > 0)
    AND json_valid(e.acp)
    AND json_extract(e.acp, '$.id') = e.thread_id
    AND json_array_length(e.acp, '$.tool_calls') = 1
), named AS (
  SELECT calls.*, json_extract(call, '$.raw_output') AS output,
    COALESCE(NULLIF(json_extract(call, '$.tool_name'), ''),
      CASE WHEN server = 'jaztools' THEN COALESCE(json_extract(call, '$.mcp.tool'), json_extract(call, '$.raw_input.tool')) END,
      json_extract(call, '$.title')) AS name
  FROM calls
  WHERE json_extract(call, '$.status') = 'completed'
    AND (server IS NULL OR server = 'jaztools')
)
SELECT named.*, v.visible FROM named
JOIN artifact_chat_visibility v ON v.thread_id = named.thread_id AND v.seq = named.seq
WHERE CASE WHEN named.name IN (SELECT prefix || 'call_tool' FROM prefixes)
    THEN COALESCE(json_extract(call, '$.raw_input.name'), json_extract(call, '$.raw_input.arguments.name'))
    ELSE named.name
  END IN (SELECT name FROM names)
  AND CASE WHEN json_valid(output) THEN
    COALESCE(json_extract(output, '$.isError'), 0) = 0 AND COALESCE(json_extract(output, '$.error'), '') IN ('', 0)
    AND EXISTS (
      SELECT 1 FROM json_tree(output) part
      WHERE (part.type = 'object' OR part.key = 'text')
        AND CASE WHEN json_valid(part.value) THEN
          json_extract(part.value, '$.app_id') <> ''
          OR (json_extract(part.value, '$.draft_id') <> '' AND json_extract(part.value, '$.bundle_sha256') <> '')
        END
    )
  END;

CREATE VIEW bot_chat_entries AS
SELECT thread_id, seq, projection_key FROM session_events
WHERE type IN ('room_message', 'voice_message', 'mcp_app', 'artifact', 'permission_request', 'loop_created', 'agent_switch')
  OR (type = 'bot_activity' AND json_extract(CASE WHEN json_valid(content) THEN content END, '$.kind') = 'unreachable')
UNION ALL
SELECT thread_id, seq, projection_key FROM bot_artifact_calls WHERE visible = 1;

CREATE VIEW bot_chat_events AS
SELECT thread_id, seq, projection_key, projection_op, type, content, acp, plan, permission, created_at_ms FROM session_events
WHERE type IN ('acp', 'room_message', 'voice_message', 'bot_activity', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch')
UNION ALL
SELECT thread_id, seq, projection_key, projection_op, type, content, acp, plan, permission, created_at_ms FROM bot_artifact_calls WHERE visible = 1;

UPDATE threads SET transcript_revision = transcript_revision + 1
WHERE id IN (SELECT thread_id FROM bot_artifact_calls);

-- +goose Down
DROP VIEW bot_chat_events;
DROP VIEW bot_chat_entries;
DROP VIEW bot_artifact_calls;
DROP VIEW artifact_chat_visibility;
DROP INDEX idx_session_events_artifact_calls;
