CREATE TABLE allocations_v2 (
    instance_id TEXT PRIMARY KEY,
    adb_port INTEGER NOT NULL CHECK(adb_port BETWEEN 1024 AND 65535),
    data_path TEXT NOT NULL UNIQUE,
    project_id INTEGER NOT NULL CHECK(project_id > 0),
    reserved_at TEXT NOT NULL,
    adb_released_at TEXT,
    project_released_at TEXT,
    released_at TEXT,
    CHECK(
        released_at IS NULL
        OR (adb_released_at IS NOT NULL AND project_released_at IS NOT NULL)
    ),
    FOREIGN KEY(instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

INSERT INTO allocations_v2(
    instance_id,
    adb_port,
    data_path,
    project_id,
    reserved_at,
    adb_released_at,
    project_released_at,
    released_at
)
SELECT
    instance_id,
    adb_port,
    data_path,
    project_id,
    reserved_at,
    released_at,
    released_at,
    released_at
FROM allocations;

DROP TABLE allocations;
ALTER TABLE allocations_v2 RENAME TO allocations;

CREATE UNIQUE INDEX allocations_active_adb_port_unique
    ON allocations(adb_port)
    WHERE adb_released_at IS NULL;

CREATE UNIQUE INDEX allocations_active_project_id_unique
    ON allocations(project_id)
    WHERE project_released_at IS NULL;

CREATE TABLE quarantines (
    id TEXT PRIMARY KEY,
    operation_id TEXT NOT NULL UNIQUE,
    instance_id TEXT NOT NULL,
    source_data_path TEXT NOT NULL,
    quarantine_path TEXT NOT NULL UNIQUE,
    project_id INTEGER NOT NULL CHECK(project_id > 0),
    replacement_project_id INTEGER CHECK(replacement_project_id > 0),
    status TEXT NOT NULL
        CHECK(status IN ('reserved', 'moved', 'cleaning', 'cleaned', 'failed')),
    retention_until TEXT NOT NULL,
    created_at TEXT NOT NULL,
    moved_at TEXT,
    cleaning_started_at TEXT,
    cleaned_at TEXT,
    last_error TEXT,
    FOREIGN KEY(operation_id) REFERENCES operations(id),
    FOREIGN KEY(instance_id) REFERENCES instances(id)
);

CREATE UNIQUE INDEX quarantines_active_project_id_unique
    ON quarantines(project_id)
    WHERE status != 'cleaned';

CREATE UNIQUE INDEX quarantines_active_replacement_project_id_unique
    ON quarantines(replacement_project_id)
    WHERE replacement_project_id IS NOT NULL AND status != 'cleaned';

CREATE INDEX quarantines_cleanup_due_idx
    ON quarantines(status, retention_until);
