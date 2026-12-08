-- name: CanonicalHistoryMessages :many
SELECT m.thread_id, m.seq, m.role, m.content, m.reasoning, m.blocks, m.created_at_ms, m.from_user, m.provider_input
FROM thread_history h
JOIN messages m ON m.thread_id = h.thread_id AND m.seq = h.source_seq
WHERE h.thread_id = sqlc.arg(thread_id) AND h.is_message = 1
  AND h.seq IN (sqlc.slice('seqs'))
ORDER BY h.seq;
