-- name: ListMessagesByThread :many
SELECT
  thread_id,
  seq,
  role,
  content,
  reasoning,
  blocks,
  created_at_ms,
  from_user,
  provider_input
FROM messages
WHERE messages.thread_id = sqlc.arg(thread_id)
  AND (sqlc.arg(include_pending) OR NOT EXISTS (
    SELECT 1 FROM pending_sends AS p WHERE p.thread_id = messages.thread_id AND p.seq = messages.seq
  ))
ORDER BY messages.seq;

-- name: FindInputMessageReceipt :one
SELECT 1
FROM messages
JOIN json_each(NULLIF(trim(messages.blocks), '')) AS block
JOIN json_each(CAST(sqlc.arg(receipts) AS TEXT)) AS receipt
  ON block.value ->> '$.type' = receipt.value ->> '$.type'
  AND block.value ->> '$.request_id' = receipt.value ->> '$.request_id'
  AND block.value ->> '$.id' IS receipt.value ->> '$.id'
WHERE messages.thread_id = sqlc.arg(thread_id) AND messages.role = 'user'
LIMIT 1;

-- name: ListUserMessageBoundaries :many
SELECT seq, created_at_ms
FROM messages
WHERE thread_id = sqlc.arg(thread_id)
  AND role = 'user'
  AND (NOT sqlc.arg(chat_only) OR from_user = 1)
  AND seq < CASE WHEN sqlc.arg(before_seq) = 0 THEN 9223372036854775807 ELSE sqlc.arg(before_seq) END
ORDER BY seq DESC
LIMIT sqlc.arg(limit_count);

-- name: ListRecentHumanMessages :many
SELECT thread_id, seq, role, content, reasoning, blocks, created_at_ms, from_user, provider_input
FROM messages
WHERE thread_id = sqlc.arg(thread_id) AND role = 'user' AND from_user = 1
ORDER BY seq DESC
LIMIT sqlc.arg(limit_count);

-- name: GetMessageTime :one
SELECT created_at_ms
FROM messages
WHERE thread_id = sqlc.arg(thread_id)
  AND seq = sqlc.arg(seq);

-- name: LatestUserMessageBeforeEvent :one
WITH boundary AS (
  SELECT boundary_messages.seq
  FROM messages AS boundary_messages
  WHERE boundary_messages.thread_id = sqlc.arg(thread_id)
    AND boundary_messages.created_at_ms > sqlc.arg(created_at_ms)
  ORDER BY boundary_messages.seq
  LIMIT 1
)
SELECT messages.seq, messages.created_at_ms
FROM messages
WHERE messages.thread_id = sqlc.arg(thread_id)
  AND messages.role = 'user'
  AND ((SELECT seq FROM boundary) IS NULL OR messages.seq < (SELECT seq FROM boundary))
ORDER BY messages.seq DESC
LIMIT 1;

-- name: NextMessageSeq :one
SELECT COALESCE(MAX(seq), 0) + 1 AS seq
FROM messages
WHERE thread_id = sqlc.arg(thread_id);

-- name: ListMessagesByThreadRange :many
SELECT
  thread_id,
  seq,
  role,
  content,
  reasoning,
  blocks,
  created_at_ms,
  from_user,
  provider_input
FROM messages
WHERE thread_id = sqlc.arg(thread_id)
  AND seq >= sqlc.arg(start_seq)
  AND seq < CASE WHEN sqlc.arg(before_seq) = 0 THEN 9223372036854775807 ELSE sqlc.arg(before_seq) END
  AND (NOT sqlc.arg(chat_only) OR (role = 'user' AND from_user = 1))
ORDER BY seq;

-- name: ListMessageRangeSizes :many
SELECT
  seq,
  role,
  created_at_ms,
  LENGTH(CAST(content AS BLOB))
    + COALESCE(LENGTH(CAST(reasoning AS BLOB)), 0)
    + LENGTH(CAST(blocks AS BLOB)) AS bytes
FROM messages
WHERE thread_id = sqlc.arg(thread_id)
  AND seq >= sqlc.arg(start_seq)
  AND seq < CASE WHEN sqlc.arg(before_seq) = 0 THEN 9223372036854775807 ELSE sqlc.arg(before_seq) END
  AND (NOT sqlc.arg(chat_only) OR (role = 'user' AND from_user = 1))
ORDER BY seq DESC;

-- name: DeleteMessagesAfter :exec
DELETE FROM messages
WHERE thread_id = sqlc.arg(thread_id) AND seq > sqlc.arg(after_seq);

-- name: InsertMessage :exec
INSERT INTO messages (
  thread_id,
  seq,
  role,
  content,
  reasoning,
  blocks,
  created_at_ms,
  from_user,
  provider_input
) VALUES (
  sqlc.arg(thread_id),
  sqlc.arg(seq),
  sqlc.arg(role),
  sqlc.arg(content),
  sqlc.narg(reasoning),
  sqlc.arg(blocks),
  sqlc.arg(created_at_ms),
  sqlc.arg(from_user),
  sqlc.narg(provider_input)
);
