CREATE TABLE images (
    id TEXT PRIMARY KEY,
    android_release TEXT NOT NULL,
    api_level INTEGER NOT NULL,
    image_digest TEXT NOT NULL UNIQUE,
    architecture TEXT NOT NULL,
    minimum_kernel TEXT,
    boot_profile_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('testing', 'approved', 'deprecated', 'blocked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE resource_profiles (
    id TEXT PRIMARY KEY,
    cpu_millicores INTEGER NOT NULL CHECK(cpu_millicores > 0),
    memory_bytes INTEGER NOT NULL CHECK(memory_bytes > 0),
    memory_swap_bytes INTEGER NOT NULL CHECK(memory_swap_bytes >= memory_bytes),
    pids_limit INTEGER NOT NULL CHECK(pids_limit > 0),
    disk_bytes INTEGER NOT NULL CHECK(disk_bytes > 0),
    inode_limit INTEGER NOT NULL CHECK(inode_limit > 0),
    status TEXT NOT NULL CHECK(status IN ('approved', 'deprecated', 'blocked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE proxy_profiles (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK(mode IN ('none', 'http', 'pac')),
    config_json TEXT NOT NULL,
    secret_reference TEXT,
    status TEXT NOT NULL CHECK(status IN ('approved', 'deprecated', 'blocked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

ALTER TABLE instances ADD COLUMN image_id TEXT REFERENCES images(id);
ALTER TABLE instances ADD COLUMN resource_profile_id TEXT REFERENCES resource_profiles(id);
ALTER TABLE instances ADD COLUMN proxy_profile_id TEXT REFERENCES proxy_profiles(id);

CREATE TABLE allocations (
    instance_id TEXT PRIMARY KEY,
    adb_port INTEGER NOT NULL UNIQUE CHECK(adb_port BETWEEN 1024 AND 65535),
    data_path TEXT NOT NULL UNIQUE,
    project_id INTEGER NOT NULL UNIQUE CHECK(project_id > 0),
    reserved_at TEXT NOT NULL,
    released_at TEXT,
    FOREIGN KEY(instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE INDEX allocations_active_adb_port_idx
    ON allocations(adb_port)
    WHERE released_at IS NULL;

CREATE INDEX allocations_active_project_id_idx
    ON allocations(project_id)
    WHERE released_at IS NULL;
