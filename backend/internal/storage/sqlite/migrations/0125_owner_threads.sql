-- +goose Up
-- The existing delete trigger also clears the account's cached transcript pages.
DELETE FROM cloud_threads
WHERE NOT EXISTS (
  SELECT 1 FROM cloud_accounts a
  WHERE a.id = cloud_threads.account_id
    AND a.org_id = cloud_threads.org_id
    AND a.user_id <> ''
    AND a.user_id = cloud_threads.owner_user_id
);
ALTER TABLE cloud_threads DROP COLUMN visibility;
ALTER TABLE cloud_threads DROP COLUMN personal_sources_enabled;
ALTER TABLE local_thread_user_state DROP COLUMN personal_sources_enabled;

-- +goose Down
ALTER TABLE cloud_threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE cloud_threads ADD COLUMN personal_sources_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE local_thread_user_state ADD COLUMN personal_sources_enabled INTEGER;
