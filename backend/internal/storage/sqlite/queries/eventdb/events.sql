-- name: ListSessionEvents :many
SELECT
  thread_id,
  seq,
  coalesce_key,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
ORDER BY seq;

-- name: ListOverviewEvents :many
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
  AND type IN ('provider_subagent', 'agent_session', 'agent_task', 'agent_switch')
ORDER BY seq;

-- name: ListLatestACPTurn :many
WITH boundary AS (
  SELECT seq
  FROM session_events
  WHERE thread_id = sqlc.arg(thread_id)
    AND type = 'acp'
    AND json_extract(acp, '$.id') = sqlc.arg(thread_id)
    AND json_extract(acp, '$.state') IN ('idle', 'failed', 'cancelled')
  ORDER BY seq DESC
  LIMIT 1 OFFSET 1
)
SELECT
  events.thread_id,
  events.seq,
  events.projection_key,
  events.projection_op,
  events.type,
  events.content,
  events.acp,
  events.plan,
  events.permission,
  events.created_at_ms
FROM session_events AS events
WHERE events.thread_id = sqlc.arg(thread_id)
  AND events.seq > COALESCE((SELECT boundary.seq FROM boundary), 0)
ORDER BY events.seq;

-- name: LatestSessionEventOfType :one
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
  AND type = sqlc.arg(type)
ORDER BY seq DESC
LIMIT 1;

-- name: LatestBotRoomMessage :one
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
  AND type = 'room_message'
  AND json_extract(content, '$.bot_id') = sqlc.arg(bot_id)
ORDER BY seq DESC
LIMIT 1;

-- name: ListBotActivityEvents :many
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
  AND type = 'bot_activity'
  AND created_at_ms >= sqlc.arg(since_ms)
ORDER BY seq;

-- name: ListSessionEventCompactionPage :many
SELECT
  thread_id,
  seq,
  coalesce_key,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
  AND seq > sqlc.arg(after_seq)
ORDER BY seq
LIMIT sqlc.arg(limit_count);

-- name: BotChatPageTarget :one
SELECT CAST(COALESCE(MIN(seq), 0) AS INTEGER) AS seq
FROM (
  SELECT MAX(seq) AS seq FROM session_events
  WHERE thread_id = sqlc.arg(thread_id)
    AND (type IN ('room_message', 'voice_message', 'mcp_app', 'artifact', 'permission_request', 'loop_created', 'agent_switch')
      OR (type = 'bot_activity' AND json_extract(CASE WHEN json_valid(content) THEN content END, '$.kind') = 'unreachable'))
  GROUP BY CASE WHEN projection_key <> '' THEN 'k:' || projection_key ELSE 's:' || CAST(seq AS TEXT) END
  ORDER BY seq DESC LIMIT sqlc.arg(turns)
);

-- name: ListRecentBotConversationEvents :many
WITH ranked AS (
  SELECT
    type,
    content,
    created_at_ms,
    seq,
    ROW_NUMBER() OVER (
      PARTITION BY CASE WHEN projection_key <> '' THEN 'k:' || projection_key ELSE 's:' || CAST(seq AS TEXT) END
      ORDER BY seq DESC
    ) AS rn
  FROM session_events
  WHERE thread_id = sqlc.arg(thread_id) AND type IN ('room_message', 'voice_message')
    AND (type = 'voice_message' OR (
      json_extract(CASE WHEN json_valid(content) THEN content END, '$.speaker') = 'bot'
      AND json_extract(CASE WHEN json_valid(content) THEN content END, '$.bot_id') = thread_id
    ))
)
SELECT type, content, created_at_ms
FROM ranked
WHERE rn = 1
ORDER BY seq DESC
LIMIT sqlc.arg(limit_count);

-- name: BotChatPageStart :one
SELECT CAST(COALESCE((
  SELECT MAX(seq) AS seq FROM session_events
  WHERE thread_id = sqlc.arg(thread_id) AND seq < sqlc.arg(before_seq)
    AND (type IN ('room_message', 'voice_message', 'mcp_app', 'artifact', 'permission_request', 'loop_created', 'agent_switch')
      OR (type = 'bot_activity' AND json_extract(CASE WHEN json_valid(content) THEN content END, '$.kind') = 'unreachable'))
  GROUP BY CASE WHEN projection_key <> '' THEN 'k:' || projection_key ELSE 's:' || CAST(seq AS TEXT) END
  ORDER BY seq DESC LIMIT 1 OFFSET sqlc.arg(turns)
), 0) AS INTEGER) AS seq;

-- name: ListSessionEventPage :many
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE session_events.thread_id = sqlc.arg(thread_id)
  AND session_events.seq < sqlc.arg(before_seq)
  AND session_events.seq > sqlc.arg(start_seq)
  AND NOT sqlc.arg(chat_only)
UNION ALL
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE session_events.thread_id = sqlc.arg(thread_id)
  AND session_events.seq < sqlc.arg(before_seq)
  AND session_events.seq > sqlc.arg(start_seq)
  AND sqlc.arg(chat_only)
  AND session_events.type IN ('acp', 'room_message', 'voice_message', 'bot_activity', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch')
ORDER BY seq DESC
LIMIT sqlc.arg(limit_count);

-- name: ListSessionEventPageSizes :many
SELECT
  seq,
  LENGTH(CAST(content AS BLOB))
    + COALESCE(LENGTH(CAST(acp AS BLOB)), 0)
    + COALESCE(LENGTH(CAST(plan AS BLOB)), 0)
    + COALESCE(LENGTH(CAST(permission AS BLOB)), 0) AS bytes
FROM session_events
WHERE session_events.thread_id = sqlc.arg(thread_id)
  AND session_events.seq < sqlc.arg(before_seq)
  AND session_events.seq > sqlc.arg(start_seq)
  AND NOT sqlc.arg(chat_only)
UNION ALL
SELECT
  seq,
  LENGTH(CAST(content AS BLOB))
    + COALESCE(LENGTH(CAST(acp AS BLOB)), 0)
    + COALESCE(LENGTH(CAST(plan AS BLOB)), 0)
    + COALESCE(LENGTH(CAST(permission AS BLOB)), 0) AS bytes
FROM session_events
WHERE session_events.thread_id = sqlc.arg(thread_id)
  AND session_events.seq < sqlc.arg(before_seq)
  AND session_events.seq > sqlc.arg(start_seq)
  AND sqlc.arg(chat_only)
  AND session_events.type IN ('acp', 'room_message', 'voice_message', 'bot_activity', 'mcp_app', 'artifact', 'permission_request', 'permission_response', 'loop_created', 'agent_switch')
ORDER BY seq DESC
LIMIT sqlc.arg(limit_count);

-- name: LatestSessionEventSeq :one
SELECT CAST(COALESCE(MAX(seq), 0) AS INTEGER) AS seq
FROM session_events
WHERE thread_id = sqlc.arg(thread_id);

-- name: ListSessionEventsAfter :many
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
  AND seq > sqlc.arg(after_seq)
ORDER BY seq;

-- name: ListSessionEventsAfterTime :many
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id)
  AND created_at_ms > sqlc.arg(after_ms)
ORDER BY seq;

-- name: NextSessionEventSeq :one
SELECT COALESCE(MAX(seq), 0) + 1 AS seq
FROM session_events
WHERE thread_id = sqlc.arg(thread_id);

-- name: GetSessionEventCompactionState :one
SELECT event_compaction_version, event_revision, status
FROM threads
WHERE id = sqlc.arg(thread_id);

-- name: NextSessionEventCompaction :one
SELECT id
FROM threads
WHERE event_compaction_version = 0
  AND status <> sqlc.arg(running_status)
ORDER BY event_revision DESC, updated_at_ms
LIMIT 1;

-- name: HasPendingSessionEventCompaction :one
SELECT EXISTS (
  SELECT 1
  FROM threads
  WHERE event_compaction_version = 0
    AND status <> sqlc.arg(running_status)
);

-- name: AdvanceSessionEventRevision :exec
UPDATE threads
SET event_revision = event_revision + 1,
    event_compaction_version = CASE
      WHEN sqlc.arg(compaction_pending) THEN 0
      ELSE event_compaction_version
    END
WHERE id = sqlc.arg(thread_id);

-- name: CompleteSessionEventCompaction :execrows
UPDATE threads
SET event_compaction_version = 1
WHERE id = sqlc.arg(thread_id)
  AND event_compaction_version = 0
  AND event_revision = sqlc.arg(event_revision)
  AND status <> sqlc.arg(running_status);

-- name: SkipSessionEventCompaction :execrows
UPDATE threads
SET event_compaction_version = 2
WHERE id = sqlc.arg(thread_id)
  AND event_compaction_version = 0
  AND event_revision = sqlc.arg(event_revision)
  AND status <> sqlc.arg(running_status);

-- name: UpsertSessionEvent :exec
INSERT INTO session_events (
  thread_id,
  seq,
  coalesce_key,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
) VALUES (
  sqlc.arg(thread_id),
  sqlc.arg(seq),
  sqlc.arg(coalesce_key),
  sqlc.arg(projection_key),
  sqlc.arg(projection_op),
  sqlc.arg(type),
  sqlc.arg(content),
  sqlc.narg(acp),
  sqlc.narg(plan),
  sqlc.narg(permission),
  sqlc.arg(created_at_ms)
)
ON CONFLICT(thread_id, seq) DO UPDATE SET
  coalesce_key = excluded.coalesce_key,
  projection_key = excluded.projection_key,
  projection_op = excluded.projection_op,
  type = excluded.type,
  content = excluded.content,
  acp = excluded.acp,
  plan = excluded.plan,
  permission = excluded.permission,
  created_at_ms = excluded.created_at_ms;

-- name: UpdateSessionEvent :execrows
UPDATE session_events
SET coalesce_key = sqlc.arg(coalesce_key),
    projection_key = sqlc.arg(projection_key),
    projection_op = sqlc.arg(projection_op),
    type = sqlc.arg(type),
    content = sqlc.arg(content),
    acp = sqlc.narg(acp),
    plan = sqlc.narg(plan),
    permission = sqlc.narg(permission),
    created_at_ms = sqlc.arg(created_at_ms)
WHERE thread_id = sqlc.arg(thread_id) AND seq = sqlc.arg(seq);

-- name: DeleteSessionEventByCoalesceKey :execrows
DELETE FROM session_events
WHERE thread_id = sqlc.arg(thread_id) AND coalesce_key = sqlc.arg(coalesce_key);

-- name: GetSessionEventByCoalesceKey :one
SELECT
  thread_id,
  seq,
  projection_key,
  projection_op,
  type,
  content,
  acp,
  plan,
  permission,
  created_at_ms
FROM session_events
WHERE thread_id = sqlc.arg(thread_id) AND coalesce_key = sqlc.arg(coalesce_key);

-- name: SetSessionEventCoalesceKey :exec
UPDATE session_events
SET coalesce_key = sqlc.arg(coalesce_key)
WHERE thread_id = sqlc.arg(thread_id) AND seq = sqlc.arg(seq);

-- name: SetSessionEventProjection :exec
UPDATE session_events
SET coalesce_key = sqlc.arg(coalesce_key),
    projection_key = sqlc.arg(projection_key),
    projection_op = sqlc.arg(projection_op)
WHERE thread_id = sqlc.arg(thread_id) AND seq = sqlc.arg(seq);

-- name: DeleteSessionEvent :exec
DELETE FROM session_events
WHERE thread_id = sqlc.arg(thread_id) AND seq = sqlc.arg(seq);

-- name: DeleteSessionEvents :exec
DELETE FROM session_events
WHERE thread_id = sqlc.arg(thread_id) AND seq IN (sqlc.slice('seqs'));
