-- +goose Up
ALTER TABLE local_instructions ADD COLUMN origin TEXT NOT NULL DEFAULT '';

INSERT INTO local_instructions (scope, scope_id, kind, body_md, version, updated_at_ms, origin)
SELECT 'bot', thread_id, 'bots', prompt, lower(hex(randomblob(8))), CAST(unixepoch('subsec') * 1000 AS INTEGER), 'role'
FROM bots WHERE kind = 'bot' AND trim(prompt, char(9,10,13,32)) <> ''
ON CONFLICT (scope, scope_id, kind) DO UPDATE SET
  body_md = excluded.body_md || CASE WHEN body_md = '' THEN '' ELSE char(10,10) || body_md END,
  version = excluded.version,
  updated_at_ms = excluded.updated_at_ms
WHERE instr(char(10) || body_md || char(10), char(10) || excluded.body_md || char(10)) = 0;

ALTER TABLE bots DROP COLUMN prompt;

-- +goose Down
ALTER TABLE local_instructions DROP COLUMN origin;
ALTER TABLE bots ADD COLUMN prompt TEXT NOT NULL DEFAULT '';
