-- name: GetThreadCreationKey :one
SELECT fingerprint, thread_id, opening_turn_id FROM thread_creation_keys
WHERE workspace_id = ? AND actor_id = ? AND request_key = ?;

-- name: InsertThreadCreationKey :exec
INSERT INTO thread_creation_keys(workspace_id, actor_id, request_key, fingerprint, thread_id, opening_turn_id)
VALUES (?, ?, ?, ?, ?, ?);

-- name: GetThreadTurnReceipt :one
SELECT fingerprint, turn_id, created_at_ms FROM thread_turn_receipts
WHERE thread_id = ? AND request_key = ?;

-- name: InsertThreadTurnReceipt :exec
INSERT INTO thread_turn_receipts(thread_id, request_key, fingerprint, turn_id, created_at_ms)
VALUES (?, ?, ?, ?, ?);
