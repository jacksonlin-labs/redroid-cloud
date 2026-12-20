ALTER TABLE quarantines ADD COLUMN cleanup_attempt INTEGER NOT NULL DEFAULT 0
    CHECK(cleanup_attempt >= 0);
ALTER TABLE quarantines ADD COLUMN cleanup_max_attempts INTEGER NOT NULL DEFAULT 5
    CHECK(cleanup_max_attempts > 0);
ALTER TABLE quarantines ADD COLUMN cleanup_next_attempt_at TEXT;
ALTER TABLE quarantines ADD COLUMN cleanup_lease_owner TEXT;
ALTER TABLE quarantines ADD COLUMN cleanup_lease_until TEXT;
ALTER TABLE quarantines ADD COLUMN cleanup_claim_count INTEGER NOT NULL DEFAULT 0
    CHECK(cleanup_claim_count >= 0);

CREATE INDEX quarantines_cleanup_claim_idx
    ON quarantines(
        status,
        retention_until,
        cleanup_next_attempt_at,
        cleanup_lease_until
    );
