-- +goose Up
ALTER TABLE app_versions ADD COLUMN retained INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX idx_app_bundle ON app_versions(app_id) WHERE retained = 0;

-- +goose Down
DROP INDEX idx_app_bundle;
ALTER TABLE app_versions DROP COLUMN retained;
