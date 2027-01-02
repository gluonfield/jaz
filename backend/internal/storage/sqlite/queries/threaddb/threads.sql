-- name: ListSessions :many
SELECT sqlc.embed(threads), CAST(COALESCE((SELECT seq FROM thread_history_heads WHERE thread_id = threads.id), 0) AS INTEGER) AS transcript_head
FROM threads
WHERE archived = sqlc.arg(filter_archived)
  AND (CAST(sqlc.arg(filter_workspace_id) AS TEXT) = '' OR workspace_id = sqlc.arg(filter_workspace_id))
  AND (sqlc.arg(filter_include_children) OR parent_id IS NULL OR parent_id = '')
  AND (NOT sqlc.arg(filter_root_only) OR parent_id IS NULL OR parent_id = '')
  AND (NOT sqlc.arg(filter_parent_only) OR COALESCE(parent_id, '') = sqlc.arg(filter_parent_id))
  AND (sqlc.arg(filter_parent_id) = '' OR COALESCE(parent_id, '') = sqlc.arg(filter_parent_id))
  AND (sqlc.arg(filter_runtime) = '' OR runtime = sqlc.arg(filter_runtime))
  AND (sqlc.arg(filter_source_type) = '' OR COALESCE(source_type, '') = sqlc.arg(filter_source_type))
  AND (sqlc.arg(filter_source_id) = '' OR COALESCE(source_id, '') = sqlc.arg(filter_source_id))
  AND (
    sqlc.arg(filter_source_type) <> ''
    OR sqlc.arg(filter_source_id) <> ''
    OR sqlc.arg(filter_include_sourced)
    OR COALESCE(source_type, '') = ''
  )
  AND (sqlc.arg(filter_updated_since_ms) = 0 OR updated_at_ms > sqlc.arg(filter_updated_since_ms))
  AND (CAST(sqlc.arg(filter_query) AS TEXT) = '' OR instr(lower(COALESCE(title, '') || char(10) || slug), lower(sqlc.arg(filter_query))) > 0)
  AND last_attention_at_ms <= sqlc.arg(filter_after_attention_ms)
  AND (last_attention_at_ms < sqlc.arg(filter_after_attention_ms) OR id > CAST(sqlc.arg(filter_after_id) AS TEXT))
ORDER BY last_attention_at_ms DESC, id
LIMIT CASE WHEN sqlc.arg(filter_limit) > 0 THEN sqlc.arg(filter_limit) ELSE -1 END;

-- name: ListChildSessions :many
SELECT sqlc.embed(threads), CAST(COALESCE((SELECT seq FROM thread_history_heads WHERE thread_id = threads.id), 0) AS INTEGER) AS transcript_head
FROM threads
WHERE parent_id = sqlc.arg(filter_parent_id)
  AND archived = sqlc.arg(filter_archived)
  AND (CAST(sqlc.arg(filter_workspace_id) AS TEXT) = '' OR workspace_id = sqlc.arg(filter_workspace_id))
  AND (sqlc.arg(filter_runtime) = '' OR runtime = sqlc.arg(filter_runtime))
  AND (sqlc.arg(filter_source_type) = '' OR COALESCE(source_type, '') = sqlc.arg(filter_source_type))
  AND (sqlc.arg(filter_source_id) = '' OR COALESCE(source_id, '') = sqlc.arg(filter_source_id))
  AND (
    sqlc.arg(filter_source_type) <> ''
    OR sqlc.arg(filter_source_id) <> ''
    OR sqlc.arg(filter_include_sourced)
    OR COALESCE(source_type, '') = ''
  )
  AND (sqlc.arg(filter_updated_since_ms) = 0 OR updated_at_ms > sqlc.arg(filter_updated_since_ms))
  AND (CAST(sqlc.arg(filter_query) AS TEXT) = '' OR instr(lower(COALESCE(title, '') || char(10) || slug), lower(sqlc.arg(filter_query))) > 0)
  AND last_attention_at_ms <= sqlc.arg(filter_after_attention_ms)
  AND (last_attention_at_ms < sqlc.arg(filter_after_attention_ms) OR id > CAST(sqlc.arg(filter_after_id) AS TEXT))
ORDER BY last_attention_at_ms DESC, id
LIMIT CASE WHEN sqlc.arg(filter_limit) > 0 THEN sqlc.arg(filter_limit) ELSE -1 END;

-- name: LoadTranscriptSessions :many
-- A thread's own children are the threads it started: unsourced ones, or a
-- bot's work started by a thread other than the bot. A bot's own subtasks,
-- routine runs and memory searches are not.
SELECT
  id,
  slug,
  title,
  parent_id,
  status,
  acp_agent,
  acp_session_id,
  cwd,
  error,
  model_provider,
  model,
  reasoning_effort,
  created_at_ms,
  updated_at_ms,
  CAST((
    COALESCE(parent_id, '') = sqlc.arg(parent_id)
    AND archived = 0
    AND runtime = 'acp'
    AND (COALESCE(source_type, '') = '' OR (source_type = 'bot_worker' AND source_id <> parent_id))
  ) AS INTEGER) AS direct_child
FROM threads
WHERE (
    parent_id = sqlc.arg(parent_id)
    AND archived = 0
    AND runtime = 'acp'
    AND (COALESCE(source_type, '') = '' OR (source_type = 'bot_worker' AND source_id <> parent_id))
  )
  OR id IN (sqlc.slice('ids'))
ORDER BY last_attention_at_ms DESC, id;

-- name: ListOverviewChildren :many
SELECT
  id,
  slug,
  title,
  status,
  acp_agent,
  model,
  reasoning_effort,
  archived,
  updated_at_ms
FROM threads
WHERE parent_id = sqlc.arg(parent_id)
  AND runtime = 'acp'
  AND (COALESCE(source_type, '') = '' OR (source_type = 'bot_worker' AND source_id <> parent_id))
ORDER BY last_attention_at_ms DESC, id;

-- name: GetSession :one
SELECT * FROM threads
WHERE id = sqlc.arg(ref) OR slug = sqlc.arg(ref)
LIMIT 1;

-- name: GetSessionWithTranscript :one
SELECT sqlc.embed(threads), CAST(COALESCE((SELECT seq FROM thread_history_heads WHERE thread_id = threads.id), 0) AS INTEGER) AS transcript_head
FROM threads
WHERE id = sqlc.arg(ref) OR slug = sqlc.arg(ref)
LIMIT 1;

-- name: ListRunningBotChildren :many
SELECT child.id, child.title
FROM threads AS child
JOIN threads AS bot ON bot.id = child.parent_id AND bot.source_type = 'bot' AND bot.archived = 0
WHERE child.parent_id = sqlc.arg(bot_id)
  AND bot.workspace_id = sqlc.arg(workspace_id)
  AND child.workspace_id = bot.workspace_id
  AND child.archived = 0
  AND child.runtime = 'acp'
  AND child.status = 'running'
  AND COALESCE(child.source_type, '') IN ('', 'bot_worker')
ORDER BY child.last_attention_at_ms DESC, child.id;

-- name: GetThreadIDByID :one
SELECT id
FROM threads
WHERE id = sqlc.arg(id)
LIMIT 1;

-- name: GetThreadIDBySlug :one
SELECT id
FROM threads
WHERE slug = sqlc.arg(slug)
LIMIT 1;

-- name: UpsertSession :exec
INSERT INTO threads (
  id,
  slug,
  title,
  description,
  manual_title,
  title_locked,
  parent_id,
  status,
  runtime,
  acp_agent,
  acp_session_id,
  cwd,
  artifact_surface,
  mcp_server_policy,
  cloud_credential_profile_id,
  deferred_mcp_tools,
  project_path,
  additional_directories,
  error,
  model_provider,
  model,
  reasoning_effort,
  response_verbosity,
  input_tokens,
  cached_input_tokens,
  cached_write_tokens,
  output_tokens,
  reasoning_output_tokens,
  total_tokens,
  context_tokens,
  context_window_tokens,
  queued_messages,
  source_type,
  source_id,
  archived,
  created_at_ms,
  updated_at_ms,
  last_attention_at_ms,
  pinned,
  pending_steer_message,
  unread,
  goal,
  turn,
  workspace_id
) VALUES (
  sqlc.arg(id),
  sqlc.arg(slug),
  sqlc.narg(title),
  sqlc.arg(description),
  sqlc.arg(manual_title),
  sqlc.arg(title_locked),
  sqlc.narg(parent_id),
  sqlc.arg(status),
  sqlc.arg(runtime),
  sqlc.narg(acp_agent),
  sqlc.narg(acp_session_id),
  sqlc.narg(cwd),
  sqlc.narg(artifact_surface),
  sqlc.narg(mcp_server_policy),
  sqlc.narg(cloud_credential_profile_id),
  sqlc.arg(deferred_mcp_tools),
  sqlc.narg(project_path),
  sqlc.narg(additional_directories),
  sqlc.narg(error),
  sqlc.narg(model_provider),
  sqlc.narg(model),
  sqlc.narg(reasoning_effort),
  sqlc.arg(response_verbosity),
  sqlc.arg(input_tokens),
  sqlc.arg(cached_input_tokens),
  sqlc.arg(cached_write_tokens),
  sqlc.arg(output_tokens),
  sqlc.arg(reasoning_output_tokens),
  sqlc.arg(total_tokens),
  sqlc.arg(context_tokens),
  sqlc.arg(context_window_tokens),
  sqlc.arg(queued_messages),
  sqlc.narg(source_type),
  sqlc.narg(source_id),
  sqlc.arg(archived),
  sqlc.arg(created_at_ms),
  sqlc.arg(updated_at_ms),
  sqlc.arg(last_attention_at_ms),
  sqlc.arg(pinned),
  sqlc.arg(pending_steer_message),
  sqlc.arg(unread),
  sqlc.arg(goal),
  sqlc.arg(turn),
  sqlc.arg(workspace_id)
)
ON CONFLICT(id) DO UPDATE SET
  slug = excluded.slug,
  title = excluded.title,
  manual_title = excluded.manual_title,
  title_locked = excluded.title_locked,
  parent_id = excluded.parent_id,
  status = excluded.status,
  error = excluded.error,
  runtime = excluded.runtime,
  acp_agent = excluded.acp_agent,
  acp_session_id = excluded.acp_session_id,
  cwd = excluded.cwd,
  artifact_surface = excluded.artifact_surface,
  mcp_server_policy = excluded.mcp_server_policy,
  cloud_credential_profile_id = excluded.cloud_credential_profile_id,
  deferred_mcp_tools = excluded.deferred_mcp_tools,
  project_path = excluded.project_path,
  additional_directories = excluded.additional_directories,
  model_provider = excluded.model_provider,
  model = excluded.model,
  reasoning_effort = excluded.reasoning_effort,
  input_tokens = excluded.input_tokens,
  cached_input_tokens = excluded.cached_input_tokens,
  cached_write_tokens = excluded.cached_write_tokens,
  output_tokens = excluded.output_tokens,
  reasoning_output_tokens = excluded.reasoning_output_tokens,
  total_tokens = excluded.total_tokens,
  context_tokens = excluded.context_tokens,
  context_window_tokens = excluded.context_window_tokens,
  queued_messages = CASE WHEN threads.source_type IS 'swarm_worker' AND threads.archived = 1 THEN threads.queued_messages ELSE excluded.queued_messages END,
  source_type = excluded.source_type,
  source_id = CASE WHEN threads.source_type IS 'swarm_worker' THEN threads.source_id ELSE excluded.source_id END,
  archived = CASE WHEN threads.source_type IS 'swarm_worker' THEN threads.archived ELSE excluded.archived END,
  created_at_ms = excluded.created_at_ms,
  updated_at_ms = excluded.updated_at_ms,
  last_attention_at_ms = excluded.last_attention_at_ms,
  pinned = excluded.pinned,
  pending_steer_message = excluded.pending_steer_message,
  unread = excluded.unread,
  workspace_id = excluded.workspace_id,
  turn = CASE WHEN excluded.status IN ('running', 'interrupted') THEN threads.turn ELSE '' END;

-- name: ListSessionSubtree :many
WITH RECURSIVE subtree(id) AS (
  SELECT threads.id FROM threads WHERE threads.id = sqlc.arg(id)
  UNION
  SELECT threads.id
  FROM threads
  JOIN subtree ON threads.parent_id = subtree.id
)
SELECT subtree.id FROM subtree;

-- name: IsSubtreeRunning :one
WITH RECURSIVE subtree(id, status) AS (
  SELECT threads.id, threads.status FROM threads WHERE threads.id = sqlc.arg(id)
  UNION
  SELECT threads.id, threads.status
  FROM threads
  JOIN subtree ON threads.parent_id = subtree.id
)
SELECT EXISTS (SELECT 1 FROM subtree WHERE subtree.status = 'running');

-- name: IsMainBot :one
SELECT EXISTS (SELECT 1 FROM bots WHERE thread_id = sqlc.arg(thread_id) AND main = 1);

-- name: SetArchived :many
UPDATE threads
SET
  archived = sqlc.arg(archived),
  unread = CASE WHEN sqlc.arg(archived) != 0 THEN 0 ELSE unread END
WHERE id IN (sqlc.slice('ids'))
  AND (sqlc.arg(archived) != 0 OR source_type IS NOT 'swarm_worker'
    OR (coalesce(source_id, '') <> '' AND NOT EXISTS (
      SELECT 1 FROM swarm_members WHERE thread_id = threads.id AND state = 'killed'
    )))
RETURNING id;

-- name: SetPinned :exec
UPDATE threads
SET pinned = sqlc.arg(pinned)
WHERE id = sqlc.arg(id) OR parent_id = sqlc.arg(id);

-- name: SetThreadSpace :exec
UPDATE threads
SET space_id = sqlc.narg(space_id)
WHERE id = sqlc.arg(id);

-- name: UpdateSessionTitle :exec
UPDATE threads
SET
  title = sqlc.narg(title),
  manual_title = 1
WHERE id = sqlc.arg(id);

-- name: UpdateSessionTitleFromRuntime :execrows
UPDATE threads
SET
  title = sqlc.narg(title),
  manual_title = 0
WHERE id = sqlc.arg(id) AND manual_title = 0 AND title_locked = 0;

-- name: UpdateSessionTitleFromAgent :execrows
UPDATE threads
SET title = sqlc.narg(title), title_locked = 1
WHERE id = sqlc.arg(id) AND manual_title = 0;

-- name: UpdateGeneratedSessionTitle :execrows
UPDATE threads
SET title = sqlc.narg(title), title_locked = 1, updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id) AND manual_title = 0 AND title_locked = 0;

-- name: ReplaceRuntimeSessionID :execrows
UPDATE threads
SET
  acp_session_id = sqlc.narg(new_session_id),
  updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id)
  AND COALESCE(acp_session_id, '') = sqlc.arg(old_session_id);

-- name: HasAgentTranscript :one
-- After an agent switch only the new agent's events count: its native session
-- starts fresh at the switch, and a prompt it received always leaves events.
WITH switched AS (
  SELECT MAX(seq) AS seq
  FROM session_events
  WHERE thread_id = sqlc.arg(id) AND type = 'agent_switch'
)
SELECT CAST(
  ((SELECT seq FROM switched) IS NULL AND EXISTS(
    SELECT 1 FROM messages AS m
    WHERE m.thread_id = sqlc.arg(id)
      AND NOT EXISTS (SELECT 1 FROM pending_sends AS p WHERE p.thread_id = m.thread_id AND p.seq = m.seq)
  ))
  OR EXISTS(SELECT 1 FROM session_events WHERE session_events.thread_id = sqlc.arg(id) AND session_events.type NOT IN (sqlc.slice('outside_types')) AND session_events.seq > COALESCE((SELECT seq FROM switched), 0))
AS INTEGER)
FROM threads
WHERE threads.id = sqlc.arg(id);

-- name: UpdateSessionStatus :exec
UPDATE threads
SET
  status = sqlc.arg(status),
  turn = CASE sqlc.arg(status) WHEN 'idle' THEN '' WHEN 'error' THEN '' ELSE turn END,
  error = sqlc.narg(error),
  updated_at_ms = sqlc.arg(updated_at_ms),
  last_attention_at_ms = CASE
    WHEN CAST(sqlc.arg(touch_attention) AS INTEGER) != 0 THEN sqlc.arg(last_attention_at_ms)
    ELSE last_attention_at_ms
  END
WHERE id = sqlc.arg(id);

-- name: CompleteSession :exec
UPDATE threads
SET
  status = 'idle',
  turn = '',
  error = NULL,
  unread = 1,
  updated_at_ms = sqlc.arg(completed_at_ms),
  last_attention_at_ms = sqlc.arg(completed_at_ms),
  last_completed_at_ms = sqlc.arg(completed_at_ms)
WHERE id = sqlc.arg(id);

-- name: TouchThread :exec
UPDATE threads
SET updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id);

-- name: TouchSessionAttention :exec
UPDATE threads
SET
  updated_at_ms = sqlc.arg(updated_at_ms),
  last_attention_at_ms = sqlc.arg(last_attention_at_ms)
WHERE id = sqlc.arg(id);

-- name: SetBackgroundWork :exec
UPDATE threads SET background_work = sqlc.arg(live) WHERE id = sqlc.arg(id);

-- name: ClearBackgroundWork :exec
UPDATE threads SET background_work = 0 WHERE background_work <> 0;

-- name: SetThreadUnread :exec
UPDATE threads
SET unread = sqlc.arg(unread)
WHERE id = sqlc.arg(id);

-- name: UpdateGoal :exec
UPDATE threads
SET
  goal = sqlc.arg(goal),
  turn = CASE WHEN sqlc.arg(goal) = '{}' AND turn <> '' THEN json_remove(turn, '$.goal_requested') ELSE turn END,
  updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id);

-- name: AddUsage :exec
UPDATE threads SET
  input_tokens = input_tokens + sqlc.arg(input_tokens),
  cached_input_tokens = cached_input_tokens + sqlc.arg(cached_input_tokens),
  cached_write_tokens = cached_write_tokens + sqlc.arg(cached_write_tokens),
  output_tokens = output_tokens + sqlc.arg(output_tokens),
  reasoning_output_tokens = reasoning_output_tokens + sqlc.arg(reasoning_output_tokens),
  total_tokens = total_tokens + sqlc.arg(total_tokens),
  context_tokens = CASE
    WHEN CAST(sqlc.arg(context_tokens) AS INTEGER) > 0 THEN CAST(sqlc.arg(context_tokens) AS INTEGER)
    ELSE context_tokens
  END,
  context_window_tokens = CASE
    WHEN CAST(sqlc.arg(context_window_tokens) AS INTEGER) > 0 THEN CAST(sqlc.arg(context_window_tokens) AS INTEGER)
    ELSE context_window_tokens
  END,
  updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id);

-- name: ResetRunningThreads :exec
UPDATE threads
SET
  status = sqlc.arg(status),
  error = NULL
WHERE status = sqlc.arg(running_status);

-- name: ListErrorThreadIDsWithoutError :many
SELECT id
FROM threads
WHERE status = sqlc.arg(status)
  AND (error IS NULL OR error = '');

-- name: SetThreadError :exec
UPDATE threads
SET error = sqlc.narg(error)
WHERE id = sqlc.arg(id);
-- name: GetTranscriptCheckpoint :one
SELECT transcript_revision AS revision,
  CAST(COALESCE((SELECT seq FROM thread_history_heads WHERE thread_id = threads.id), 0) AS INTEGER) AS head
FROM threads
WHERE id = sqlc.arg(id);

-- name: AdvanceTranscriptRevision :exec
UPDATE threads
SET transcript_revision = transcript_revision + 1
WHERE id = sqlc.arg(id);

-- name: UpdateSessionModel :execrows
UPDATE threads
SET context_window_tokens = CASE WHEN model IS sqlc.narg(model) THEN context_window_tokens ELSE 0 END,
    model = sqlc.narg(model), reasoning_effort = sqlc.narg(reasoning_effort), updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id);


-- name: SwitchSessionAgent :execrows
UPDATE threads
SET acp_agent = sqlc.arg(agent), acp_session_id = NULL,
    cloud_credential_profile_id = sqlc.narg(credential_profile_id),
    model_provider = sqlc.narg(model_provider), model = sqlc.narg(model),
    reasoning_effort = sqlc.narg(reasoning_effort), context_window_tokens = 0
WHERE id = sqlc.arg(id) AND runtime = 'acp' AND status NOT IN ('running', 'interrupted')
  AND NOT (archived = 1 AND source_type IS 'swarm_worker');
