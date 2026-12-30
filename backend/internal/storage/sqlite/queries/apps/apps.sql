-- name: InsertAppDraft :exec
INSERT INTO app_drafts (
  id,
  workspace_id,
  target_app_id,
  thread_scoped,
  source_key,
  source_thread_id,
  title,
  description,
  icon_json,
  kind,
  bundle_sha256,
  entry_path,
  storage_dir,
  size_bytes,
  file_count,
  manifest_json,
  capabilities_json,
  allowed_tools_json,
  external_urls_json,
  warnings_json,
  files_json,
  expires_at_ms,
  created_at_ms
) VALUES (
  sqlc.arg(id),
  sqlc.arg(workspace_id),
  sqlc.arg(target_app_id),
  sqlc.arg(thread_scoped),
  sqlc.arg(source_key),
  sqlc.arg(source_thread_id),
  sqlc.arg(title),
  sqlc.arg(description),
  sqlc.arg(icon_json),
  sqlc.arg(kind),
  sqlc.arg(bundle_sha256),
  sqlc.arg(entry_path),
  sqlc.arg(storage_dir),
  sqlc.arg(size_bytes),
  sqlc.arg(file_count),
  sqlc.arg(manifest_json),
  sqlc.arg(capabilities_json),
  sqlc.arg(allowed_tools_json),
  sqlc.arg(external_urls_json),
  sqlc.arg(warnings_json),
  sqlc.arg(files_json),
  sqlc.arg(expires_at_ms),
  sqlc.arg(created_at_ms)
);

-- name: GetAppDraft :one
SELECT
  id, workspace_id, target_app_id, source_thread_id, title, description,
  icon_json, kind, bundle_sha256, entry_path, storage_dir, size_bytes,
  file_count, manifest_json, capabilities_json, allowed_tools_json,
  external_urls_json, warnings_json, files_json, expires_at_ms,
  consumed_at_ms, created_at_ms, thread_scoped, source_key
FROM app_drafts
WHERE id = sqlc.arg(id)
LIMIT 1;

-- name: ConsumeAppDraft :execrows
UPDATE app_drafts
SET consumed_at_ms = sqlc.arg(consumed_at_ms)
WHERE id = sqlc.arg(id)
  AND consumed_at_ms IS NULL
  AND expires_at_ms > sqlc.arg(now_ms)
  AND bundle_sha256 = sqlc.arg(bundle_sha256);

-- name: GetApp :one
SELECT
  a.id, a.workspace_id, a.source_thread_id, a.source_key, a.title, a.description,
  a.icon_json, a.kind, a.visibility, a.current_version, a.status, a.in_library,
  a.created_at_ms, a.updated_at_ms,
  CAST(COALESCE(la.loop_id, '') AS TEXT) AS loop_id,
  COALESCE(v.bundle_sha256, '') AS bundle_sha256,
  COALESCE(v.entry_path, '') AS entry_path,
  COALESCE(v.capabilities_json, '[]') AS capabilities_json,
  COALESCE(v.allowed_tools_json, '[]') AS allowed_tools_json
FROM apps a
LEFT JOIN app_versions v ON v.app_id = a.id AND v.version = a.current_version
LEFT JOIN loop_apps la ON la.app_id = a.id
WHERE a.id = sqlc.arg(id)
  AND a.status = 'active'
LIMIT 1;

-- name: GetAppIDByLoop :one
SELECT la.app_id
FROM loop_apps la
JOIN apps a ON a.id = la.app_id AND a.status = 'active'
WHERE la.loop_id = sqlc.arg(loop_id);

-- name: GetAppIDBySource :one
SELECT id
FROM apps
WHERE workspace_id = sqlc.arg(workspace_id)
  AND source_thread_id = sqlc.arg(source_thread_id)
  AND source_key = sqlc.arg(source_key)
  AND status = 'active';

-- name: GetAppForPublish :one
SELECT a.kind, a.visibility, a.status,
  CAST(MAX(a.current_version, COALESCE((
    SELECT MAX(v.version) FROM app_versions v WHERE v.app_id = a.id
  ), 0)) + 1 AS INTEGER) AS next_revision
FROM apps a
WHERE a.id = sqlc.arg(app_id);

-- name: ListApps :many
SELECT
  a.id, a.workspace_id, a.source_thread_id, a.source_key, a.title, a.description,
  a.icon_json, a.kind, a.visibility, a.current_version, a.status, a.in_library,
  a.created_at_ms, a.updated_at_ms,
  CAST(COALESCE(la.loop_id, '') AS TEXT) AS loop_id,
  COALESCE(v.bundle_sha256, '') AS bundle_sha256,
  COALESCE(v.entry_path, '') AS entry_path,
  COALESCE(v.capabilities_json, '[]') AS capabilities_json,
  COALESCE(v.allowed_tools_json, '[]') AS allowed_tools_json
FROM apps a
LEFT JOIN app_versions v ON v.app_id = a.id AND v.version = a.current_version
LEFT JOIN loop_apps la ON la.app_id = a.id
WHERE a.status = 'active'
  AND (a.current_version > 0 OR a.kind = 'board')
  AND (CAST(sqlc.arg(filter_workspace_id) AS TEXT) = '' OR a.workspace_id = sqlc.arg(filter_workspace_id))
  AND CASE WHEN CAST(sqlc.arg(filter_source_thread_id) AS TEXT) = ''
    THEN a.in_library ELSE a.source_thread_id = sqlc.arg(filter_source_thread_id) END
  AND (CAST(sqlc.arg(filter_kind) AS TEXT) = '' OR a.kind = sqlc.arg(filter_kind))
  AND (CAST(sqlc.arg(filter_query) AS TEXT) = '' OR LOWER(a.title) LIKE '%' || LOWER(sqlc.arg(filter_query)) || '%' OR LOWER(a.description) LIKE '%' || LOWER(sqlc.arg(filter_query)) || '%')
ORDER BY a.updated_at_ms DESC, a.id ASC;

-- name: InsertApp :exec
INSERT INTO apps (
  id, workspace_id, source_thread_id, source_key, title, description, icon_json,
  kind, visibility, current_version, status, created_at_ms, updated_at_ms, in_library
) VALUES (
  sqlc.arg(id), sqlc.arg(workspace_id), sqlc.arg(source_thread_id), sqlc.arg(source_key),
  sqlc.arg(title), sqlc.arg(description), sqlc.arg(icon_json),
  sqlc.arg(kind), sqlc.arg(visibility), sqlc.arg(current_version),
  'active', sqlc.arg(created_at_ms), sqlc.arg(updated_at_ms), sqlc.arg(in_library)
);

-- name: UpdateAppPublished :exec
UPDATE apps
SET title = sqlc.arg(title),
    description = sqlc.arg(description),
    icon_json = sqlc.arg(icon_json),
    kind = sqlc.arg(kind),
    visibility = sqlc.arg(visibility),
    in_library = in_library OR CAST(sqlc.arg(promote) AS BOOLEAN),
    current_version = sqlc.arg(current_version),
    updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id)
  AND status = 'active';

-- name: UpdateAppMeta :exec
UPDATE apps
SET title = sqlc.arg(title),
    description = sqlc.arg(description),
    icon_json = sqlc.arg(icon_json),
    visibility = sqlc.arg(visibility),
    in_library = sqlc.arg(in_library),
    updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id)
  AND status = 'active';

-- name: MarkAppDeleting :execrows
UPDATE apps
SET status = 'deleting',
    updated_at_ms = sqlc.arg(updated_at_ms)
WHERE id = sqlc.arg(id)
  AND status = 'active';

-- name: ListAppStorageDirs :many
SELECT storage_dir
FROM app_versions
WHERE app_id = sqlc.arg(app_id);

-- name: DeleteAppDraftsForApp :exec
DELETE FROM app_drafts
WHERE target_app_id = sqlc.arg(app_id);

-- name: DeleteAppRow :exec
DELETE FROM apps
WHERE id = sqlc.arg(id);

-- name: DeleteReplacedAppBundle :one
DELETE FROM app_versions
WHERE app_id = sqlc.arg(app_id) AND retained = 0
RETURNING storage_dir;

-- name: InsertAppBundle :exec
INSERT INTO app_versions (
  app_id, version, bundle_sha256, entry_path, storage_dir,
  size_bytes, file_count, manifest_json, capabilities_json,
  allowed_tools_json, external_urls_json, files_json, created_at_ms, retained
) VALUES (
  sqlc.arg(app_id), sqlc.arg(version), sqlc.arg(bundle_sha256),
  sqlc.arg(entry_path), sqlc.arg(storage_dir), sqlc.arg(size_bytes),
  sqlc.arg(file_count), sqlc.arg(manifest_json), sqlc.arg(capabilities_json),
  sqlc.arg(allowed_tools_json), sqlc.arg(external_urls_json),
  sqlc.arg(files_json), sqlc.arg(created_at_ms), 0
);

-- name: GetAppBundle :one
SELECT v.version, v.bundle_sha256, v.entry_path, v.storage_dir,
  v.capabilities_json, v.allowed_tools_json, v.files_json
FROM apps a
JOIN app_versions v ON v.app_id = a.id AND v.version = a.current_version
WHERE a.id = sqlc.arg(app_id) AND a.status = 'active';

-- name: ListAppKV :many
SELECT app_id, scope_type, scope_owner_id, key, value_text, revision, size_bytes, updated_by, updated_at_ms
FROM app_kv
WHERE app_id = sqlc.arg(app_id)
  AND scope_type = sqlc.arg(scope_type)
  AND scope_owner_id = sqlc.arg(scope_owner_id)
  AND (CAST(sqlc.arg(prefix) AS TEXT) = '' OR key LIKE sqlc.arg(prefix) || '%')
ORDER BY key ASC;

-- name: SumAppKVBytes :one
SELECT CAST(COALESCE(SUM(size_bytes), 0) AS INTEGER) AS total_bytes
FROM app_kv
WHERE app_id = sqlc.arg(app_id);

-- name: GetAppKV :one
SELECT app_id, scope_type, scope_owner_id, key, value_text, revision, size_bytes, updated_by, updated_at_ms
FROM app_kv
WHERE app_id = sqlc.arg(app_id)
  AND scope_type = sqlc.arg(scope_type)
  AND scope_owner_id = sqlc.arg(scope_owner_id)
  AND key = sqlc.arg(key)
LIMIT 1;

-- name: UpsertAppKV :exec
INSERT INTO app_kv (
  app_id, scope_type, scope_owner_id, key, value_text, revision, size_bytes, updated_by, updated_at_ms
) VALUES (
  sqlc.arg(app_id), sqlc.arg(scope_type), sqlc.arg(scope_owner_id),
  sqlc.arg(key), sqlc.arg(value_text), sqlc.arg(revision),
  sqlc.arg(size_bytes), sqlc.arg(updated_by), sqlc.arg(updated_at_ms)
)
ON CONFLICT (app_id, scope_type, scope_owner_id, key) DO UPDATE SET
  value_text = excluded.value_text,
  revision = excluded.revision,
  size_bytes = excluded.size_bytes,
  updated_by = excluded.updated_by,
  updated_at_ms = excluded.updated_at_ms;

-- name: DeleteAppKV :exec
DELETE FROM app_kv
WHERE app_id = sqlc.arg(app_id)
  AND scope_type = sqlc.arg(scope_type)
  AND scope_owner_id = sqlc.arg(scope_owner_id)
  AND key = sqlc.arg(key);

-- name: AppThreadExists :one
SELECT EXISTS(SELECT 1 FROM threads WHERE id = sqlc.arg(thread_id));

-- name: PromoteBoardTileApp :exec
UPDATE apps SET in_library = TRUE WHERE id = sqlc.arg(app_id);

-- name: CanUnsaveApp :one
SELECT EXISTS(
  SELECT 1 FROM apps a JOIN threads t ON t.id = a.source_thread_id
  WHERE a.id = sqlc.arg(app_id) AND a.kind <> 'board'
    AND NOT EXISTS (SELECT 1 FROM board_tiles WHERE app_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM loop_apps WHERE app_id = a.id)
    AND NOT EXISTS (
      SELECT 1 FROM app_versions v, json_each(v.files_json) f
      WHERE v.app_id = a.id AND v.version = a.current_version
        AND json_extract(f.value, '$.path') = 'widget.json'
    )
);

-- name: ThreadAppStorageDirs :many
SELECT v.storage_dir FROM app_versions v
JOIN apps a ON a.id = v.app_id
WHERE a.source_thread_id = sqlc.arg(thread_id) AND NOT a.in_library
UNION ALL
SELECT d.storage_dir FROM app_drafts d
WHERE (d.source_thread_id = sqlc.arg(thread_id) AND thread_scoped)
   OR target_app_id IN (
     SELECT a.id FROM apps a WHERE a.source_thread_id = sqlc.arg(thread_id) AND NOT a.in_library
   );

-- name: DeleteThreadAppDrafts :exec
DELETE FROM app_drafts
WHERE (app_drafts.source_thread_id = sqlc.arg(thread_id) AND app_drafts.thread_scoped)
   OR target_app_id IN (
     SELECT a.id FROM apps a WHERE a.source_thread_id = sqlc.arg(thread_id) AND NOT a.in_library
   );

-- name: DeleteThreadApps :exec
DELETE FROM apps WHERE source_thread_id = sqlc.arg(thread_id) AND NOT in_library;
