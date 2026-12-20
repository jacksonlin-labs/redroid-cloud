-- Catalog image ids become opaque, like instance ids.
--
-- The early entries were named after what they held (android-14-identity-gms),
-- and the build pipeline rewrote those same ids on every rebuild. A name that
-- describes the content goes stale the moment the content changes, and the
-- console already generates image-<uuid> for everything it creates. This gives
-- the older rows the same shape; their human-readable name stays in `name`.
--
-- image_id_renames keeps the mapping. It is what audit events and old notes
-- still say, and it is what a manual rollback would replay in reverse: the
-- binary rollback path restores controller.db from the pre-deploy backup, so
-- nothing here has to be undone by a down migration.
CREATE TABLE image_id_renames (
    old_id TEXT PRIMARY KEY,
    new_id TEXT NOT NULL UNIQUE,
    renamed_at TEXT NOT NULL
);

INSERT INTO image_id_renames(old_id, new_id, renamed_at)
SELECT
    id,
    'image-' ||
        lower(hex(randomblob(4))) || '-' ||
        lower(hex(randomblob(2))) || '-4' ||
        substr(lower(hex(randomblob(2))), 2) || '-' ||
        substr('89ab', 1 + (abs(random()) % 4), 1) ||
        substr(lower(hex(randomblob(2))), 2) || '-' ||
        lower(hex(randomblob(6))),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM images
WHERE id NOT LIKE 'image-%';

-- Foreign keys are off while migrations run, and the migrator re-checks them
-- afterwards, so the two updates can land in either order.
UPDATE instances
SET image_id = (
    SELECT new_id FROM image_id_renames WHERE old_id = instances.image_id
)
WHERE image_id IN (SELECT old_id FROM image_id_renames);

UPDATE images
SET id = (SELECT new_id FROM image_id_renames WHERE old_id = images.id)
WHERE id IN (SELECT old_id FROM image_id_renames);
