-- Per-instance hardware overrides.
--
-- Until now an instance was pinned for life to the resource profile it was
-- created from, and that profile is immutable while any instance references it.
-- The effect was that CPU, memory, quota and display settings could not be
-- adjusted after creation at all.
--
-- These columns hold the per-instance value for one field. NULL keeps the
-- instance following its resource profile, which is what every existing row
-- does, so the effective value is always
--   COALESCE(instances.<field>, resource_profiles.<field>).

ALTER TABLE instances ADD COLUMN cpu_millicores INTEGER
    CHECK(cpu_millicores IS NULL OR cpu_millicores > 0);
ALTER TABLE instances ADD COLUMN memory_bytes INTEGER
    CHECK(memory_bytes IS NULL OR memory_bytes > 0);
ALTER TABLE instances ADD COLUMN memory_swap_bytes INTEGER
    CHECK(memory_swap_bytes IS NULL OR memory_swap_bytes > 0);
ALTER TABLE instances ADD COLUMN pids_limit INTEGER
    CHECK(pids_limit IS NULL OR pids_limit > 0);
ALTER TABLE instances ADD COLUMN disk_bytes INTEGER
    CHECK(disk_bytes IS NULL OR disk_bytes > 0);
ALTER TABLE instances ADD COLUMN inode_limit INTEGER
    CHECK(inode_limit IS NULL OR inode_limit > 0);
ALTER TABLE instances ADD COLUMN boot_profile_json TEXT;
ALTER TABLE instances ADD COLUMN configured_at TEXT;
