-- T15: schedule trigger type, cron targets, and instance.ready run records.
ALTER TABLE automation_schedules
    ADD COLUMN trigger_type varchar(32) NOT NULL DEFAULT 'cron',
    ADD COLUMN instance_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN params_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE automation_schedules
    ADD CONSTRAINT automation_schedules_trigger_check CHECK (
        trigger_type IN ('cron', 'instance.ready')
    );

CREATE TABLE automation_instance_ready_runs (
    instance_id varchar(128) NOT NULL,
    schedule_id uuid NOT NULL REFERENCES automation_schedules (id) ON DELETE CASCADE,
    job_id uuid NOT NULL REFERENCES automation_jobs (id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (instance_id, schedule_id)
);

CREATE INDEX automation_instance_ready_runs_job_idx
    ON automation_instance_ready_runs (job_id);
