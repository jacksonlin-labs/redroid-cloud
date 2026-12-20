-- T31: nested script agent runs stay off the T27 claim queue.
ALTER TABLE agent_runs
    ADD COLUMN parent_task_run_id uuid REFERENCES automation_task_runs (id) ON DELETE SET NULL;

DROP INDEX IF EXISTS agent_runs_queued_idx;

CREATE INDEX agent_runs_queued_idx
    ON agent_runs (created_at, id)
    WHERE status = 'queued' AND parent_task_run_id IS NULL;
