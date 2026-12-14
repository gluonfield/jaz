-- +goose Up
CREATE TEMP TABLE former_marketplace (repo TEXT PRIMARY KEY);
INSERT INTO former_marketplace VALUES
    ('cambridgeadvancedsystems/jaz-plugins-official'),
    ('cambridgeadvancedsystems/jaz-plugins-official.git'),
    ('https://github.com/cambridgeadvancedsystems/jaz-plugins-official'),
    ('https://github.com/cambridgeadvancedsystems/jaz-plugins-official.git');

DELETE FROM plugin_sources
WHERE id = 'cambridgeadvancedsystems/jaz-plugins-official'
  AND workspace_id IN (SELECT workspace_id FROM plugin_sources WHERE id = 'gluonfield/jaz-plugins-official');

UPDATE plugin_sources
SET id = 'gluonfield/jaz-plugins-official',
    repository = 'gluonfield/jaz-plugins-official',
    url = 'https://github.com/gluonfield/jaz-plugins-official.git',
    catalog_json = (
        SELECT json_group_array(json_replace(entry.value,
            '$.source_repo', 'gluonfield/jaz-plugins-official',
            '$.repository', CASE
                WHEN json_extract(entry.value, '$.repository') IN (SELECT repo FROM former_marketplace)
                THEN 'gluonfield/jaz-plugins-official'
                ELSE json_extract(entry.value, '$.repository')
            END,
            '$.upstream_repo', CASE
                WHEN json_extract(entry.value, '$.upstream_repo') IN (SELECT repo FROM former_marketplace)
                THEN 'https://github.com/gluonfield/jaz-plugins-official'
                ELSE json_extract(entry.value, '$.upstream_repo')
            END
        ))
        FROM json_each(CASE WHEN json_valid(catalog_json) THEN catalog_json ELSE '[]' END) AS entry
        WHERE entry.type = 'object'
    ),
    catalog_import_key = ''
WHERE id = 'cambridgeadvancedsystems/jaz-plugins-official';

UPDATE plugin_state
SET source_id = 'gluonfield/jaz-plugins-official',
    source_repository = CASE
        WHEN source_repository IN (SELECT repo FROM former_marketplace) THEN 'gluonfield/jaz-plugins-official'
        ELSE source_repository
    END
WHERE source_id = 'cambridgeadvancedsystems/jaz-plugins-official';

DROP TABLE former_marketplace;

-- +goose Down
SELECT 1;
