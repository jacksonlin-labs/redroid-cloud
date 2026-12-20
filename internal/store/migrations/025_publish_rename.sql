-- ADR-021, SR-T40: the provider adb server (5038) is the only device data
-- plane, so the per-instance switch now means only "connect this instance to
-- it" and is called publish. RENAME COLUMN keeps every value and rewrites the CHECK constraint
-- that 007 attached to the column.
--
-- Rollback follows 024: the binary rollback path restores controller.db from
-- the pre-deploy backup. An old binary cannot run on this schema; it would
-- query the column by its old name.
ALTER TABLE instances RENAME COLUMN publish_to_stf TO publish;

-- Operation plans are rebuilt from request_json on every claim and step
-- checkpoint. A queued or running operation still carrying the old top-level
-- key would decode as publish=false and drop its publish step mid-flight, so
-- every stored request moves to the new key. Nested reconfigure plans already
-- used "publish" and are untouched; the old key never appeared nested.
UPDATE operations
SET request_json = replace(request_json, '"publishToStf":', '"publish":')
WHERE request_json LIKE '%"publishToStf":%';
