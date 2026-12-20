ALTER TABLE instances ADD COLUMN publish_to_stf INTEGER NOT NULL DEFAULT 0
    CHECK(publish_to_stf IN (0, 1));

CREATE TABLE instance_leases (
    instance_id TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL,
    max_expires_at TEXT NOT NULL,
    grace_until TEXT,
    reclaim_policy TEXT NOT NULL
        CHECK(reclaim_policy IN ('stop', 'delete', 'reset_then_stop')),
    status TEXT NOT NULL
        CHECK(status IN ('active', 'grace', 'reclaiming', 'reclaimed')),
    reaper_owner TEXT,
    reaper_lease_until TEXT,
    reaper_next_attempt_at TEXT,
    reaper_attempt INTEGER NOT NULL DEFAULT 0 CHECK(reaper_attempt >= 0),
    reaper_claim_count INTEGER NOT NULL DEFAULT 0 CHECK(reaper_claim_count >= 0),
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE INDEX instance_leases_reaper_claim_idx
    ON instance_leases(
        status,
        expires_at,
        grace_until,
        reaper_next_attempt_at,
        reaper_lease_until
    );
