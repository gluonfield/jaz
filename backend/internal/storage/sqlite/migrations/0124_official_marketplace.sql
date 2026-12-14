-- +goose Up
UPDATE OR IGNORE plugin_sources
SET id = 'gluonfield/jaz-plugins-official',
    repository = 'gluonfield/jaz-plugins-official',
    url = 'https://github.com/gluonfield/jaz-plugins-official.git',
    catalog_json = replace(catalog_json, '"' || id || '"', '"gluonfield/jaz-plugins-official"'),
    catalog_import_key = ''
WHERE id = 'cambridgeadvancedsystems/jaz-plugins-official';

DELETE FROM plugin_sources WHERE id = 'cambridgeadvancedsystems/jaz-plugins-official';

UPDATE plugin_state
SET source_id = 'gluonfield/jaz-plugins-official',
    source_repository = CASE
        WHEN source_repository IN (source_id, source_id || '.git', 'https://github.com/' || source_id, 'https://github.com/' || source_id || '.git')
        THEN 'gluonfield/jaz-plugins-official'
        ELSE source_repository
    END
WHERE source_id = 'cambridgeadvancedsystems/jaz-plugins-official';

-- +goose Down
SELECT 1;
