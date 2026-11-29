-- name: ListThreadReactions :many
SELECT message_id, emoji
FROM message_reactions
WHERE thread_id = sqlc.arg(thread_id)
ORDER BY rowid;

-- name: ListMessageReactions :many
SELECT emoji
FROM message_reactions
WHERE thread_id = sqlc.arg(thread_id) AND message_id = sqlc.arg(message_id)
ORDER BY rowid;

-- name: AddMessageReaction :execrows
INSERT INTO message_reactions (thread_id, message_id, emoji)
VALUES (sqlc.arg(thread_id), sqlc.arg(message_id), sqlc.arg(emoji))
ON CONFLICT DO NOTHING;

-- name: RemoveMessageReaction :execrows
DELETE FROM message_reactions
WHERE thread_id = sqlc.arg(thread_id) AND message_id = sqlc.arg(message_id) AND emoji = sqlc.arg(emoji);
