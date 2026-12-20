-- T19: instance, budgets, watchers, and pause/exhaust statuses for agent runs.
ALTER TABLE agent_runs
    ALTER COLUMN status TYPE varchar(32);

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
            'cancelled',
            'budget_exhausted',
            'paused'
        )
    );

ALTER TABLE agent_runs
    ADD COLUMN instance_id varchar(128) NOT NULL DEFAULT '';

ALTER TABLE agent_runs
    ADD COLUMN max_duration_ms integer;

ALTER TABLE agent_runs
    ADD COLUMN token_budget integer;

ALTER TABLE agent_runs
    ADD COLUMN token_used integer NOT NULL DEFAULT 0;

ALTER TABLE agent_runs
    ADD COLUMN vision boolean NOT NULL DEFAULT false;

ALTER TABLE agent_runs
    ADD COLUMN watchers_json jsonb NOT NULL DEFAULT '[]'::jsonb;
