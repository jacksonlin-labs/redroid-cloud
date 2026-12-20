-- V3.0 automation and agent tables. Job status is an explicit enum, never a
-- boolean success bit. Model keys are ciphertext; webhook secrets are hashes.
-- agent:run is a two-segment code like dashboard:view; widen the 0001 check
-- before inserting it (0001 hash is frozen).

ALTER TABLE permissions DROP CONSTRAINT IF EXISTS permissions_code_check;
ALTER TABLE permissions ADD CONSTRAINT permissions_code_check CHECK (
    code ~ '^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$'
    OR code IN ('dashboard:view', 'agent:run')
);

CREATE TABLE automation_scripts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name varchar(128) NOT NULL,
    description text,
    owner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    created_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX automation_scripts_owner_idx ON automation_scripts (owner_user_id)
    WHERE deleted_at IS NULL;

CREATE TABLE automation_script_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    script_id uuid NOT NULL REFERENCES automation_scripts (id) ON DELETE RESTRICT,
    version integer NOT NULL,
    definition_json jsonb NOT NULL,
    published_at timestamptz,
    created_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (script_id, version)
);

CREATE TABLE automation_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    script_version_id uuid REFERENCES automation_script_versions (id) ON DELETE RESTRICT,
    action_json jsonb,
    status varchar(16) NOT NULL DEFAULT 'queued',
    idempotency_key varchar(128),
    actor_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    owner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    error_code varchar(64),
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT automation_jobs_status_check CHECK (
        status IN ('queued', 'running', 'partial', 'succeeded', 'failed', 'cancelled')
    ),
    CONSTRAINT automation_jobs_payload_check CHECK (
        script_version_id IS NOT NULL OR action_json IS NOT NULL
    )
);

CREATE UNIQUE INDEX automation_jobs_actor_idempotency_uidx
    ON automation_jobs (actor_user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX automation_jobs_status_idx ON automation_jobs (status, created_at);

CREATE TABLE automation_task_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid NOT NULL REFERENCES automation_jobs (id) ON DELETE CASCADE,
    instance_id varchar(255) NOT NULL,
    attempt integer NOT NULL DEFAULT 1,
    status varchar(16) NOT NULL DEFAULT 'queued',
    error_code varchar(64),
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT automation_task_runs_status_check CHECK (
        status IN ('queued', 'running', 'partial', 'succeeded', 'failed', 'cancelled')
    ),
    CONSTRAINT automation_task_runs_error_check CHECK (
        error_code IS NULL OR error_code IN (
            'DEVICE_BUSY',
            'LEASE_TIMEOUT',
            'FORBIDDEN',
            'UNSUPPORTED',
            'TIMEOUT',
            'STEP_FAILED'
        )
    ),
    UNIQUE (job_id, instance_id, attempt)
);

CREATE INDEX automation_task_runs_job_idx ON automation_task_runs (job_id, status);

CREATE TABLE automation_step_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_run_id uuid NOT NULL REFERENCES automation_task_runs (id) ON DELETE CASCADE,
    step_id varchar(128) NOT NULL,
    sequence integer NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'queued',
    error_message text,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (task_run_id, sequence)
);

CREATE TABLE automation_artifacts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid NOT NULL REFERENCES automation_jobs (id) ON DELETE CASCADE,
    task_run_id uuid REFERENCES automation_task_runs (id) ON DELETE SET NULL,
    kind varchar(32) NOT NULL,
    file_name varchar(255) NOT NULL,
    content_type varchar(128) NOT NULL,
    size_bytes bigint NOT NULL,
    storage_key varchar(512) NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX automation_artifacts_job_idx ON automation_artifacts (job_id);

CREATE TABLE automation_schedules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    script_id uuid NOT NULL REFERENCES automation_scripts (id) ON DELETE RESTRICT,
    script_version_id uuid REFERENCES automation_script_versions (id) ON DELETE RESTRICT,
    cron varchar(128) NOT NULL,
    time_zone varchar(64) NOT NULL DEFAULT 'UTC',
    owner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    status varchar(16) NOT NULL DEFAULT 'active',
    next_run_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT automation_schedules_status_check CHECK (
        status IN ('active', 'suspended')
    )
);

CREATE INDEX automation_schedules_next_run_idx
    ON automation_schedules (status, next_run_at);

CREATE TABLE automation_webhooks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    url varchar(2048) NOT NULL,
    secret_hash varchar(64) NOT NULL,
    events_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agent_model_configs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    name varchar(128) NOT NULL,
    provider varchar(32) NOT NULL,
    model_id varchar(128) NOT NULL,
    endpoint varchar(2048),
    api_key_ciphertext text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agent_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid REFERENCES automation_jobs (id) ON DELETE SET NULL,
    model_config_id uuid REFERENCES agent_model_configs (id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    goal text NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'queued',
    allow_destructive boolean NOT NULL DEFAULT false,
    max_steps integer,
    materialized_script_id uuid REFERENCES automation_scripts (id) ON DELETE SET NULL,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT agent_runs_status_check CHECK (
        status IN ('queued', 'running', 'partial', 'succeeded', 'failed', 'cancelled')
    )
);

CREATE INDEX agent_runs_actor_idx ON agent_runs (actor_user_id, created_at);

CREATE TABLE agent_steps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
    sequence integer NOT NULL,
    tool_name varchar(128),
    input_json jsonb,
    output_json jsonb,
    status varchar(16) NOT NULL DEFAULT 'queued',
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, sequence)
);

INSERT INTO permissions (code, name) VALUES
  ('automation:script:list', 'automation:script:list'),
  ('automation:script:view', 'automation:script:view'),
  ('automation:script:create', 'automation:script:create'),
  ('automation:script:update', 'automation:script:update'),
  ('automation:script:delete', 'automation:script:delete'),
  ('automation:script:publish', 'automation:script:publish'),
  ('automation:job:run', 'automation:job:run'),
  ('automation:job:view', 'automation:job:view'),
  ('automation:job:cancel', 'automation:job:cancel'),
  ('automation:job:preempt', 'automation:job:preempt'),
  ('automation:action:shell', 'automation:action:shell'),
  ('automation:schedule:manage', 'automation:schedule:manage'),
  ('automation:artifact:download', 'automation:artifact:download'),
  ('automation:webhook:manage', 'automation:webhook:manage'),
  ('agent:run', 'agent:run'),
  ('agent:run:view', 'agent:run:view'),
  ('agent:model:manage', 'agent:model:manage')
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, updated_at = now();

WITH grants(role_code) AS (
  VALUES ('super_admin'), ('platform_admin'), ('operator'), ('developer')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM grants g
JOIN roles r ON r.code = g.role_code
JOIN permissions p ON p.code IN (
  'automation:script:list',
  'automation:script:view',
  'automation:script:create',
  'automation:script:update',
  'automation:script:delete',
  'automation:script:publish',
  'automation:job:run',
  'automation:job:view',
  'automation:job:cancel',
  'automation:action:shell',
  'automation:schedule:manage',
  'automation:artifact:download',
  'agent:run',
  'agent:run:view'
)
ON CONFLICT DO NOTHING;

WITH grants(role_code) AS (
  VALUES ('super_admin'), ('platform_admin')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM grants g
JOIN roles r ON r.code = g.role_code
JOIN permissions p ON p.code IN (
  'automation:job:preempt',
  'automation:webhook:manage',
  'agent:model:manage'
)
ON CONFLICT DO NOTHING;

WITH grants(role_code) AS (
  VALUES ('auditor')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM grants g
JOIN roles r ON r.code = g.role_code
JOIN permissions p ON p.code IN (
  'automation:script:list',
  'automation:script:view',
  'automation:job:view',
  'agent:run:view'
)
ON CONFLICT DO NOTHING;

INSERT INTO menus (type, name_key, path, icon, sort)
SELECT 'group', 'nav.automation', NULL, 'bot', 25
WHERE NOT EXISTS (
    SELECT 1 FROM menus WHERE name_key = 'nav.automation' AND type = 'group'
);

INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort)
SELECT id, 'page', 'nav.automationScripts', '/automation/scripts', 'file-code',
       'automation:script:list', 10
FROM menus
WHERE name_key = 'nav.automation' AND type = 'group'
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/automation/scripts');

INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort)
SELECT id, 'page', 'nav.automationJobs', '/automation/jobs', 'list-todo',
       'automation:job:view', 20
FROM menus
WHERE name_key = 'nav.automation' AND type = 'group'
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/automation/jobs');

INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort)
SELECT id, 'page', 'nav.automationSchedules', '/automation/schedules', 'calendar-clock',
       'automation:schedule:manage', 30
FROM menus
WHERE name_key = 'nav.automation' AND type = 'group'
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/automation/schedules');

INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort)
SELECT id, 'page', 'nav.agentRuns', '/automation/agent-runs', 'bot',
       'agent:run:view', 40
FROM menus
WHERE name_key = 'nav.automation' AND type = 'group'
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/automation/agent-runs');
