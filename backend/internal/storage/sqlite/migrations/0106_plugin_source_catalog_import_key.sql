-- +goose Up
ALTER TABLE plugin_sources ADD COLUMN catalog_import_key TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE plugin_sources DROP COLUMN catalog_import_key;
