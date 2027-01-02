-- name: ListBotThreads :many
SELECT id, COALESCE(title, '') AS title, slug, description, status, updated_at_ms, background_work,
       CAST(coalesce(json_array_length(nullif(queued_messages, '')), 0) AS INTEGER) AS queued, archived
FROM threads
WHERE source_type = 'bot_worker' AND source_id = sqlc.arg(bot_id) AND workspace_id = sqlc.arg(workspace_id);

-- name: ListBotAssignments :many
SELECT DISTINCT w.thread_id, c.id, c.name, c.status, c.question_seq, c.opened_at_ms, coalesce(c.closed_at_ms, 0) AS closed
FROM bot_commitments c JOIN bot_commitment_workers w ON w.commitment_id = c.id
WHERE c.bot_id = sqlc.arg(bot_id);

-- name: ListBotThreadQuestions :many
SELECT e.thread_id, e.seq, e.type, e.content, e.permission, e.created_at_ms
FROM threads t JOIN session_events e ON e.thread_id = t.id
WHERE (t.id = sqlc.arg(bot_id) OR (t.source_type = 'bot_worker' AND t.source_id = sqlc.arg(bot_id)))
  AND t.workspace_id = sqlc.arg(workspace_id)
  AND e.type IN ('permission_request', 'permission_response') AND e.permission IS NOT NULL
  AND (t.id = sqlc.arg(bot_id) OR e.created_at_ms > COALESCE(t.last_completed_at_ms, 0))
UNION ALL
SELECT e.thread_id, e.seq, e.type, e.content, e.permission, e.created_at_ms
FROM threads t JOIN session_events e ON e.thread_id = t.id
WHERE t.id = sqlc.arg(bot_id) AND t.workspace_id = sqlc.arg(workspace_id) AND e.type = 'room_message'
  AND e.seq IN (SELECT question_seq FROM bot_commitments
                WHERE bot_id = sqlc.arg(bot_id) AND status = 'waiting_for_user' AND closed_at_ms IS NULL)
ORDER BY thread_id, seq;

-- name: ListBotArtifacts :many
WITH saved AS (
 SELECT id, title, source_key, updated_at_ms, '' AS widget
 FROM apps
 WHERE status = 'active' AND kind = 'artifact' AND current_version > 0
   AND source_thread_id = sqlc.arg(bot_id)
   AND (updated_at_ms, id) < (sqlc.arg(before_ms), CAST(sqlc.arg(before_id) AS TEXT))
 ORDER BY updated_at_ms DESC, id DESC LIMIT sqlc.arg(page_size)
), widgets AS (
 SELECT printf('widget:%020d',seq) AS id, coalesce(json_extract(content, '$.artifact.title'), 'Widget') AS title, '' AS source_key,
        created_at_ms AS updated_at_ms, json_extract(content, '$.artifact') AS widget
 FROM session_events WHERE thread_id = sqlc.arg(bot_id) AND type = 'artifact'
   AND json_extract(content, '$.kind') = 'artifact' AND json_extract(content, '$.presented') = 1
   AND json_extract(content, '$.artifact.widget_code') <> ''
   AND (created_at_ms, printf('widget:%020d',seq)) < (sqlc.arg(before_ms), CAST(sqlc.arg(before_id) AS TEXT))
 ORDER BY created_at_ms DESC, seq DESC LIMIT sqlc.arg(page_size)
)
SELECT id, title, source_key, updated_at_ms, CAST(widget AS TEXT) AS widget FROM saved
UNION ALL SELECT * FROM widgets
ORDER BY updated_at_ms DESC, id DESC LIMIT sqlc.arg(page_size);
