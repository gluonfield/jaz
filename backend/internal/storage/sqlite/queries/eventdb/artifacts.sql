-- name: ArtifactChatVisibility :one
SELECT visible FROM artifact_chat_visibility WHERE thread_id = sqlc.arg(thread_id) AND seq = sqlc.arg(seq);

-- name: ListThreadsArtifacts :many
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
WHERE type = 'artifact' AND thread_id IN (sqlc.slice(thread_ids))
ORDER BY created_at_ms DESC, seq DESC
LIMIT ?;
