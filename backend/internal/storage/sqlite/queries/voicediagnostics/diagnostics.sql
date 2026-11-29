-- name: UpsertVoiceDiagnostic :exec
INSERT INTO voice_diagnostics (
  thread_id,
  call_id,
  record_id,
  stage,
  request_id,
  user_turn_id,
  event_id,
  source_seq,
  at_ms,
  elapsed_ms,
  provider_start_ms,
  provider_end_ms,
  detail,
  recorded_at_ms
) VALUES (
  sqlc.arg(thread_id),
  sqlc.arg(call_id),
  sqlc.arg(record_id),
  sqlc.arg(stage),
  sqlc.arg(request_id),
  sqlc.arg(user_turn_id),
  sqlc.arg(event_id),
  sqlc.arg(source_seq),
  sqlc.arg(at_ms),
  sqlc.arg(elapsed_ms),
  sqlc.narg(provider_start_ms),
  sqlc.narg(provider_end_ms),
  sqlc.arg(detail),
  sqlc.arg(recorded_at_ms)
)
ON CONFLICT(thread_id, call_id, record_id) DO UPDATE SET
  stage = excluded.stage,
  request_id = excluded.request_id,
  user_turn_id = excluded.user_turn_id,
  event_id = excluded.event_id,
  source_seq = excluded.source_seq,
  at_ms = excluded.at_ms,
  elapsed_ms = excluded.elapsed_ms,
  provider_start_ms = excluded.provider_start_ms,
  provider_end_ms = excluded.provider_end_ms,
  detail = excluded.detail,
  recorded_at_ms = excluded.recorded_at_ms;

-- name: ListVoiceDiagnostics :many
SELECT
  call_id,
  record_id,
  stage,
  request_id,
  user_turn_id,
  event_id,
  source_seq,
  at_ms,
  elapsed_ms,
  provider_start_ms,
  provider_end_ms,
  detail,
  recorded_at_ms
FROM voice_diagnostics
WHERE thread_id = sqlc.arg(thread_id)
ORDER BY id;
