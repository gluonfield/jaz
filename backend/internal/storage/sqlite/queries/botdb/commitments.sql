-- name: InsertCommitment :one
INSERT INTO bot_commitments (bot_id, requester, name, request, note, status, opened_at_ms, opened_turn_ms)
VALUES (sqlc.arg(bot_id), sqlc.arg(requester), sqlc.arg(name), sqlc.arg(request), sqlc.arg(note), sqlc.arg(status), sqlc.arg(opened_at_ms), sqlc.arg(opened_turn_ms))
RETURNING id;

-- name: OpenedTask :one
SELECT EXISTS (
  SELECT 1 FROM bot_commitments WHERE bot_id = sqlc.arg(bot_id) AND opened_turn_ms = sqlc.arg(turn_ms)
);

-- name: UpdateCommitment :exec
UPDATE bot_commitments
SET name = coalesce(sqlc.narg(name), name), request = coalesce(sqlc.narg(request), request), note = coalesce(sqlc.narg(note), note),
  status = sqlc.arg(status), question_seq = sqlc.arg(question_seq), reply_seq = sqlc.arg(reply_seq), check_at_ms = sqlc.arg(check_at_ms),
  wake_progress = sqlc.arg(wake_progress), wake_attempts = sqlc.arg(wake_attempts), wake_at_ms = sqlc.arg(wake_at_ms)
WHERE id = sqlc.arg(id) AND bot_id = sqlc.arg(bot_id);

-- name: RecordTaskReply :exec
UPDATE bot_commitments SET reply_seq = sqlc.arg(reply_seq)
WHERE bot_id = sqlc.arg(bot_id) AND status = sqlc.arg(status);

-- name: CommitmentActivity :one
SELECT c.bot_id, c.status,
  CAST(COALESCE(MAX(w.state = 'working'), 0) AS INTEGER) AS running_or_queued,
  CAST(COALESCE(MAX(t.status IN ('running', 'interrupted') OR t.background_work <> 0), 0) AS INTEGER) AS live_worker,
  CAST(EXISTS (
    SELECT 1 FROM threads b
    JOIN json_each(COALESCE(json_extract(NULLIF(b.turn, ''), '$.output.done'), '[]')) d
    WHERE b.id = c.bot_id AND d.value = c.id
  ) AS INTEGER) AS staged_delivery
FROM bot_commitments c
LEFT JOIN bot_commitment_thread_states w ON w.commitment_id = c.id
LEFT JOIN threads t ON t.id = w.thread_id
WHERE c.id = sqlc.arg(id)
GROUP BY c.id;

-- name: CloseCommitment :exec
UPDATE bot_commitments
SET status = sqlc.arg(status), note = COALESCE(sqlc.narg(note), note), closed_at_ms = sqlc.arg(closed_at_ms)
WHERE id = sqlc.arg(id);

-- name: DropDeliveredResults :exec
-- The results a commitment's threads queued for its bot before it closed as
-- done: they had all finished, so the delivery answered them. A thread still
-- serving another open task keeps its results for that task.
UPDATE threads
SET queued_messages = (
  SELECT json_group_array(json(kept.value)) FROM (
    SELECT m.value FROM json_each(threads.queued_messages) m
    WHERE json_extract(m.value, '$.kind') IS NOT 'internal'
       OR COALESCE(json_extract(m.value, '$.from'), '') NOT IN (
         SELECT d.thread_id FROM bot_commitment_workers d WHERE d.commitment_id = sqlc.arg(id)
         EXCEPT
         SELECT w.thread_id FROM bot_commitment_workers w JOIN bot_commitments o ON o.id = w.commitment_id
         WHERE o.id <> sqlc.arg(id) AND o.status IN ('pending', 'in_progress', 'waiting_for_user', 'stopped'))
    ORDER BY m.key) kept)
WHERE id = (SELECT bot_id FROM bot_commitments WHERE id = sqlc.arg(id)) AND queued_messages <> '';

-- name: ListOpenCommitments :many
SELECT * FROM bot_commitments WHERE bot_id = sqlc.arg(bot_id) AND status IN ('pending', 'in_progress', 'waiting_for_user', 'stopped') ORDER BY id;

-- name: ListClosedCommitments :many
SELECT * FROM bot_commitments
WHERE bot_id = sqlc.arg(bot_id) AND status IN ('completed', 'cancelled') AND closed_at_ms >= sqlc.arg(since_ms)
ORDER BY closed_at_ms DESC;

-- name: GetCommitment :one
SELECT * FROM bot_commitments WHERE id = ?;

-- name: CommitmentStart :many
SELECT c.status, CAST(COALESCE(p.status, '') AS TEXT) AS prerequisite_status
FROM bot_commitments c
LEFT JOIN bot_commitment_dependencies d ON d.commitment_id = c.id
LEFT JOIN bot_commitments p ON p.id = d.prerequisite_id
WHERE c.id = sqlc.arg(id) AND c.bot_id = sqlc.arg(bot_id);

-- name: LinkCommitmentThread :execrows
INSERT INTO bot_commitment_threads (thread_id, commitment_id)
SELECT t.id, c.id FROM bot_commitments c
JOIN threads t ON t.id = sqlc.arg(thread_id) AND t.source_type = 'bot_worker' AND t.source_id = c.bot_id
WHERE c.id = sqlc.arg(commitment_id) AND c.bot_id = sqlc.arg(bot_id)
ON CONFLICT (commitment_id, thread_id) DO UPDATE SET id = id;

-- name: StartCommitment :exec
UPDATE bot_commitments SET status = sqlc.arg(status) WHERE id = sqlc.arg(id);

-- name: ListCommitmentMotion :many
SELECT c.id, CAST(p.moving AS INTEGER) AS moving, CAST(p.blocked AS INTEGER) AS blocked
FROM bot_commitments c JOIN bot_commitment_progress p ON p.commitment_id = c.id
WHERE c.id IN (sqlc.slice(ids));

-- name: ListCommitmentWatches :many
SELECT c.id, c.bot_id, c.status, c.check_at_ms, c.wake_at_ms, c.wake_attempts, c.wake_progress,
  CAST(p.progress AS TEXT) AS progress, CAST(p.moving AS INTEGER) AS moving, CAST(p.blocked AS INTEGER) AS blocked,
  CAST(b.archived = 0 AND b.background_work = 0 AND b.status IN ('idle', 'error') AND b.turn = ''
    AND json_array_length(COALESCE(NULLIF(b.queued_messages, ''), '[]')) = 0 AS INTEGER) AS bot_ready
FROM bot_commitments c JOIN bot_commitment_progress p ON p.commitment_id = c.id
JOIN threads b ON b.id = c.bot_id
WHERE c.bot_id = sqlc.narg(bot_id) OR CAST(sqlc.narg(bot_id) AS TEXT) IS NULL
ORDER BY c.id;

-- name: SetCommitmentRetry :exec
UPDATE bot_commitments SET wake_progress = sqlc.arg(progress), wake_at_ms = sqlc.arg(at_ms), wake_attempts = sqlc.arg(attempts)
WHERE id = sqlc.arg(id);

-- name: DeleteCommitmentDependencies :exec
DELETE FROM bot_commitment_dependencies WHERE commitment_id = ?;

-- name: LinkCommitmentDependency :execrows
INSERT INTO bot_commitment_dependencies (commitment_id, prerequisite_id)
SELECT c.id, p.id FROM bot_commitments c JOIN bot_commitments p ON p.bot_id = c.bot_id
WHERE c.id = sqlc.arg(commitment_id) AND p.id = sqlc.arg(prerequisite_id);

-- name: CommitmentDependencyCycle :one
WITH RECURSIVE ancestors(id) AS (
  SELECT id FROM bot_commitments WHERE id = sqlc.arg(prerequisite_id)
  UNION
  SELECT d.prerequisite_id FROM bot_commitment_dependencies d JOIN ancestors a ON a.id = d.commitment_id
)
SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = sqlc.arg(commitment_id));

-- name: ListCommitmentDependencies :many
SELECT commitment_id, prerequisite_id FROM bot_commitment_dependencies
WHERE commitment_id IN (sqlc.slice(ids)) ORDER BY prerequisite_id;

-- name: ListCommitmentThreads :many
SELECT
  s.commitment_id,
  s.thread_id,
  s.slug,
  s.title,
  s.state,
  CAST(COALESCE(t.parent_id, '') AS TEXT) AS parent_id,
  t.status,
  t.updated_at_ms,
  t.last_completed_at_ms
FROM bot_commitment_thread_states s
JOIN threads t ON t.id = s.thread_id
LEFT JOIN bot_commitment_threads l
  ON l.commitment_id = s.commitment_id AND l.thread_id = s.thread_id
WHERE s.commitment_id IN (sqlc.slice(ids))
GROUP BY s.commitment_id, s.thread_id
ORDER BY
  MIN(s.linked),
  CASE WHEN l.id = MIN(s.linked) THEN 0 ELSE 1 END,
  t.created_at_ms,
  s.thread_id;

-- name: ListCommitmentQuestions :many
SELECT c.id, CAST(CASE WHEN e.type = 'permission_request' THEN json_extract(e.permission, '$.questions[0].question') ELSE coalesce(json_extract(e.content, '$.text'), '') END AS TEXT) AS question
FROM bot_commitments c JOIN session_events e ON e.thread_id = c.bot_id AND e.seq = c.question_seq
WHERE c.id IN (sqlc.slice(ids)) AND (e.type = 'permission_request' OR
  (e.type = 'room_message' AND json_valid(e.content) AND json_extract(e.content, '$.speaker') = 'bot'));

-- name: ListCommitmentOpeningMessages :many
SELECT c.id, c.opened_turn_ms, e.seq, CAST(json_extract(e.content, '$.answers') AS TEXT) AS answers
FROM bot_commitments c JOIN session_events e ON e.thread_id = c.bot_id
WHERE c.id IN (sqlc.slice(ids)) AND c.opened_turn_ms > 0
  AND e.created_at_ms BETWEEN c.opened_turn_ms AND c.opened_at_ms
  AND e.type = 'room_message' AND json_valid(e.content)
  AND json_extract(e.content, '$.speaker') = 'bot' AND json_extract(e.content, '$.answers') IS NOT NULL
ORDER BY e.seq;

-- name: StoppedTaskOwner :one
SELECT EXISTS (
  SELECT 1 FROM bot_commitment_workers w JOIN bot_commitments c ON c.id = w.commitment_id
  JOIN threads t ON t.id = w.thread_id
  WHERE (t.id = sqlc.arg(thread_id) OR t.slug = sqlc.arg(thread_id)) AND c.status = 'stopped'
);

-- name: CommitmentWorkerIDs :many
SELECT DISTINCT thread_id FROM bot_commitment_workers WHERE commitment_id = ?;

-- name: OpenTaskQuestion :one
SELECT c.bot_id, CAST(json_extract(e.permission, '$.id') AS TEXT) AS request_id
FROM bot_commitments c JOIN session_events e ON e.thread_id = c.bot_id AND e.seq = c.question_seq
WHERE c.id = ? AND c.status = 'waiting_for_user' AND c.closed_at_ms IS NULL AND e.type = 'permission_request'
  AND NOT EXISTS (
    SELECT 1 FROM session_events r
    WHERE r.thread_id = c.bot_id AND r.seq > c.question_seq AND r.type = 'permission_response'
      AND json_extract(r.permission, '$.id') = json_extract(e.permission, '$.id')
      AND json_extract(r.permission, '$.status') IN ('selected', 'cancelled')
  );
