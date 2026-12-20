ALTER TABLE operations ADD COLUMN request_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE operations ADD COLUMN step_index INTEGER NOT NULL DEFAULT 0 CHECK(step_index >= 0);
ALTER TABLE operations ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 5 CHECK(max_attempts > 0);
ALTER TABLE operations ADD COLUMN lease_owner TEXT;
ALTER TABLE operations ADD COLUMN lease_until TEXT;
ALTER TABLE operations ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0
    CHECK(cancel_requested IN (0, 1));
ALTER TABLE operations ADD COLUMN claim_count INTEGER NOT NULL DEFAULT 0
    CHECK(claim_count >= 0);

CREATE INDEX operations_claim_idx
    ON operations(status, next_attempt_at, lease_until, created_at);

CREATE UNIQUE INDEX operations_one_active_per_instance
    ON operations(instance_id)
    WHERE instance_id IS NOT NULL
      AND status IN ('queued', 'running', 'retry');
