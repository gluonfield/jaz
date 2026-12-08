-- name: RootForMember :one
SELECT swarm_id FROM swarm_members WHERE thread_id = ?;

-- name: ListRoots :many
SELECT DISTINCT m.swarm_id FROM swarm_members m
JOIN threads t ON t.id = m.thread_id AND t.archived = 0
JOIN swarm_cursors c ON c.thread_id = m.thread_id
JOIN swarms s ON s.thread_id = m.swarm_id
LEFT JOIN swarm_plans p ON p.swarm_id = m.swarm_id
WHERE m.state <> 'killed' AND (
  m.state IN ('working', 'waiting')
  OR c.pending_seq > max(c.last_read_seq, c.last_nudged_seq)
  OR (m.thread_id <> m.swarm_id AND s.alerted = 0 AND p.body IS NOT NULL AND json_extract(CAST(p.body AS TEXT), '$.done') IS NOT 1)
)
ORDER BY m.swarm_id;

-- name: GetBoard :one
SELECT * FROM swarms WHERE thread_id = ?;

-- name: SaveBoard :exec
INSERT INTO swarms (thread_id, title, head_seq, progress_at, alerted)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title, head_seq = excluded.head_seq,
  progress_at = excluded.progress_at, alerted = excluded.alerted;

-- name: SaveMember :execrows
INSERT INTO swarm_members (thread_id, swarm_id, name, parent_id, state, managed_checkout)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(thread_id) DO UPDATE SET state = excluded.state, managed_checkout = excluded.managed_checkout
WHERE swarm_members.swarm_id = excluded.swarm_id;

-- name: SaveCursor :exec
INSERT INTO swarm_cursors (thread_id, last_read_seq, last_nudged_seq, pending_seq, wait_since)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(thread_id) DO UPDATE SET last_read_seq = excluded.last_read_seq,
  last_nudged_seq = excluded.last_nudged_seq, pending_seq = excluded.pending_seq, wait_since = excluded.wait_since;

-- name: ListMembers :many
SELECT m.thread_id, m.name, m.parent_id, m.state, m.managed_checkout,
  CAST(coalesce(json_extract(NULLIF(t.turn, ''), '$.next_agent.Agent'), t.acp_agent, '') AS TEXT) AS agent,
  CAST(coalesce(json_extract(NULLIF(t.turn, ''), '$.next_agent.Model'), t.model, '') AS TEXT) AS model,
  c.last_read_seq, c.last_nudged_seq, c.pending_seq, c.wait_since
FROM swarm_members m
JOIN swarm_cursors c ON c.thread_id = m.thread_id
JOIN threads t ON t.id = m.thread_id
WHERE m.swarm_id = ? ORDER BY m.parent_id != '', m.name;

-- name: AppendMessage :exec
INSERT INTO swarm_messages (swarm_id, seq, body) VALUES (?, ?, ?);

-- name: StageModel :execrows
UPDATE threads SET turn = json_set(turn, '$.next_agent', json(sqlc.arg(selection)))
WHERE id = sqlc.arg(thread_id) AND status = 'running' AND turn <> ''
  AND EXISTS (SELECT 1 FROM swarm_members WHERE thread_id = threads.id AND state <> 'killed');

-- name: StagedModel :one
SELECT CAST(json_extract(NULLIF(t.turn, ''), '$.next_agent') AS TEXT) AS selection
FROM threads t JOIN swarm_members m ON t.id = m.thread_id
WHERE t.id = sqlc.arg(thread_id) AND m.state <> 'killed'
  AND json_type(NULLIF(t.turn, ''), '$.next_agent') = 'object';

-- name: RecentMessages :many
SELECT body FROM swarm_messages WHERE swarm_id = sqlc.arg(swarm_id) AND seq <= sqlc.arg(through_seq)
ORDER BY seq DESC LIMIT sqlc.arg(page_limit);

-- name: ReadMessages :many
SELECT body FROM swarm_messages WHERE swarm_id = sqlc.arg(swarm_id) AND seq > sqlc.arg(after_seq)
ORDER BY seq LIMIT sqlc.arg(page_limit);

-- name: GetScreenshot :one
SELECT content_type, data FROM swarm_screenshots WHERE swarm_id = ? AND seq = ? AND item_index = ?;

-- name: SaveScreenshot :exec
INSERT INTO swarm_screenshots (swarm_id, seq, item_index, content_type, data)
VALUES (?, ?, ?, ?, ?);

-- name: GetPlan :one
SELECT body FROM swarm_plans WHERE swarm_id = ?;

-- name: SavePlan :exec
INSERT INTO swarm_plans (swarm_id, body) VALUES (?, ?)
ON CONFLICT(swarm_id) DO UPDATE SET body = excluded.body;

-- name: ActivateWorker :execrows
UPDATE threads SET archived = 0, source_id = sqlc.arg(swarm_id)
WHERE id = sqlc.arg(thread_id) AND source_type = 'swarm_worker' AND archived = 1 AND coalesce(source_id, '') = '';

-- name: RecoverStagedWorkers :exec
UPDATE threads SET status = 'error', error = 'Swarm worker setup was interrupted.'
WHERE source_type = 'swarm_worker' AND archived = 1 AND status = 'idle' AND coalesce(source_id, '') = '';

-- name: ArchiveWorker :exec
UPDATE threads
SET archived = 1, queued_messages = (
  SELECT json_group_array(json(value)) FROM json_each(coalesce(nullif(queued_messages, ''), '[]'))
  WHERE json_extract(value, '$.kind') IS NOT 'swarm_wake'
)
WHERE id = ?;
