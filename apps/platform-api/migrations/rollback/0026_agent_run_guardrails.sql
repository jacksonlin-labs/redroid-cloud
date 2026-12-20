UPDATE agent_runs
SET status = 'failed'
WHERE status IN ('budget_exhausted', 'paused');

ALTER TABLE agent_runs
    DROP CONSTRAINT IF EXISTS agent_runs_status_check;

ALTER TABLE agent_runs
    ADD CONSTRAINT agent_runs_status_check CHECK (
        status IN (
            'queued',
            'running',
            'partial',
            'succeeded',
            'failed',
            'cancelled'
        )
    );

ALTER TABLE agent_runs
    ALTER COLUMN status TYPE varchar(16);

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS watchers_json;

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS vision;

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS token_used;

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS token_budget;

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS max_duration_ms;

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS instance_id;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'a3cd07a97ef38460141b9adcbb9fc30b4713ec7e9676bd4fa1b86510b5ff99c7'
  AND created_at = 1787166000000;
