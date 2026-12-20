CREATE TABLE inventory_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    observed_at TEXT NOT NULL,
    docker_version TEXT NOT NULL,
    docker_api TEXT NOT NULL,
    total_count INTEGER NOT NULL,
    managed_count INTEGER NOT NULL,
    legacy_redroid_count INTEGER NOT NULL,
    support_service_count INTEGER NOT NULL,
    other_count INTEGER NOT NULL,
    finding_count INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX inventory_runs_observed_at_idx
    ON inventory_runs(observed_at);

CREATE TABLE inventory_containers (
    run_id INTEGER NOT NULL,
    container_id TEXT NOT NULL,
    name TEXT NOT NULL,
    image TEXT NOT NULL,
    state TEXT NOT NULL,
    status TEXT NOT NULL,
    classification TEXT NOT NULL,
    instance_id TEXT,
    PRIMARY KEY(run_id, container_id),
    FOREIGN KEY(run_id) REFERENCES inventory_runs(id) ON DELETE CASCADE
);

CREATE INDEX inventory_containers_instance_id_idx
    ON inventory_containers(instance_id);

CREATE TABLE reconcile_findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL,
    instance_id TEXT,
    container_id TEXT,
    detail TEXT NOT NULL,
    FOREIGN KEY(run_id) REFERENCES inventory_runs(id) ON DELETE CASCADE
);

CREATE INDEX reconcile_findings_run_kind_idx
    ON reconcile_findings(run_id, kind);
