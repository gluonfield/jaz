-- name: GetThreadCreationKey :one
SELECT fingerprint, thread_id, opening_turn_id FROM thread_creation_keys
WHERE workspace_id = ? AND actor_id = ? AND request_key = ?;

-- name: InsertThreadCreationKey :exec
INSERT INTO thread_creation_keys(workspace_id, actor_id, request_key, fingerprint, thread_id, opening_turn_id)
VALUES (?, ?, ?, ?, ?, ?);

-- name: GetThreadTurnReceipt :one
SELECT fingerprint, turn_id, created_at_ms, cloud_steer, alias_of, discarded FROM thread_turn_receipts
WHERE thread_id = ? AND request_key = ?;

-- name: InsertThreadTurnReceipt :exec
INSERT INTO thread_turn_receipts(thread_id, request_key, fingerprint, turn_id, created_at_ms, cloud_steer, alias_of)
VALUES (?, ?, ?, ?, ?, ?, ?);

-- name: PatchThread :execrows
UPDATE threads SET
  title = COALESCE(sqlc.narg(title), title),
  manual_title = CASE WHEN sqlc.narg(title) IS NULL THEN manual_title ELSE 1 END,
  space_id = CASE WHEN sqlc.narg(space_id) IS NULL THEN space_id ELSE NULLIF(sqlc.narg(space_id), '') END
WHERE id = sqlc.arg(id);

-- name: DetachThreadChildren :exec
UPDATE threads SET parent_id = NULL WHERE parent_id = ?;

-- name: DeleteThread :execrows
DELETE FROM threads WHERE id = ?;

-- name: PatchLocalThreadUserState :one
INSERT INTO local_thread_user_state(thread_id, last_read_seq, personal_sources_enabled)
VALUES (sqlc.arg(id), sqlc.arg(last_read_seq), sqlc.narg(personal_sources_enabled))
ON CONFLICT(thread_id) DO UPDATE SET
  last_read_seq = MAX(local_thread_user_state.last_read_seq, excluded.last_read_seq),
  personal_sources_enabled = COALESCE(excluded.personal_sources_enabled, local_thread_user_state.personal_sources_enabled)
RETURNING last_read_seq, personal_sources_enabled;

-- name: ReadHistoryHead :one
SELECT CAST(COALESCE((SELECT seq FROM thread_history_heads WHERE thread_id = sqlc.arg(id)), 0) AS INTEGER);
