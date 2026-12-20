-- T27: persist the Agent's own control session so occupancy can exclude it.
ALTER TABLE agent_runs
    ADD COLUMN control_session_id uuid REFERENCES control_session_records (id) ON DELETE SET NULL;

CREATE INDEX agent_runs_queued_idx
    ON agent_runs (created_at, id)
    WHERE status = 'queued';
