-- +goose Up
ALTER TABLE cloud_thread_events ADD COLUMN projection_key TEXT NOT NULL DEFAULT '';

-- Re-read bare presentations whose keys were only present on the upstream envelope.
WITH bare_presentations AS (
    SELECT account_id, thread_id, MIN(seq) - 1 AS replay_from
    FROM cloud_thread_events
    WHERE type = 'artifact' AND seq > 0
      AND CASE WHEN json_valid(payload_json) THEN
        json_extract(payload_json, '$.presented') = 1
        AND json_extract(payload_json, '$.kind') IS NOT NULL
        AND COALESCE(json_extract(payload_json, '$.replace_key'), '') = ''
      END
    GROUP BY account_id, thread_id
)
UPDATE cloud_threads
SET last_seq = MIN(last_seq, (
    SELECT replay_from FROM bare_presentations
    WHERE account_id = cloud_threads.account_id AND thread_id = cloud_threads.id
))
WHERE (account_id, id) IN (SELECT account_id, thread_id FROM bare_presentations);

-- +goose Down
ALTER TABLE cloud_thread_events DROP COLUMN projection_key;
