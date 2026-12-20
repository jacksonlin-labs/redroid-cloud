-- Rolling this back drops every group and booking created since the migration.
-- Restore platform.dump from the release backup first if that data matters.

DROP TABLE IF EXISTS platform_group_members;
DROP TABLE IF EXISTS platform_group_instances;
DROP TABLE IF EXISTS platform_groups;

-- The forward migration marked the four then-live rows 'deleted'. It cannot be
-- reversed precisely — rows deleted earlier look identical now — and every one
-- of them is a Phase 3/6 acceptance fixture pointing at an STF group that no
-- longer exists, so nothing is restored here. Use platform.dump from the
-- release backup if these rows are genuinely needed.

DELETE FROM drizzle.__drizzle_migrations
WHERE created_at = 1787108400000;
