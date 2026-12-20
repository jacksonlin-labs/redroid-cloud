DROP INDEX IF EXISTS agent_runs_queued_idx;

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS parent_task_run_id;

CREATE INDEX agent_runs_queued_idx
    ON agent_runs (created_at, id)
    WHERE status = 'queued';

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'ada9d09e5fc2fdb635563e95ecf9afae00243b54d7d65b43132e00144f903f3b'
  AND created_at = 1787180400000;
