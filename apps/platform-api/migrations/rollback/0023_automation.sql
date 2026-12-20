DROP TABLE IF EXISTS agent_steps;
DROP TABLE IF EXISTS agent_runs;
DROP TABLE IF EXISTS agent_model_configs;
DROP TABLE IF EXISTS automation_webhooks;
DROP TABLE IF EXISTS automation_schedules;
DROP TABLE IF EXISTS automation_artifacts;
DROP TABLE IF EXISTS automation_step_runs;
DROP TABLE IF EXISTS automation_task_runs;
DROP TABLE IF EXISTS automation_jobs;
DROP TABLE IF EXISTS automation_script_versions;
DROP TABLE IF EXISTS automation_scripts;

DELETE FROM menus
WHERE path IN (
  '/automation/scripts',
  '/automation/jobs',
  '/automation/schedules',
  '/automation/agent-runs'
);

DELETE FROM menus
WHERE name_key = 'nav.automation' AND type = 'group';

DELETE FROM role_permissions rp
USING permissions p
WHERE rp.permission_id = p.id
  AND p.code IN (
    'automation:script:list',
    'automation:script:view',
    'automation:script:create',
    'automation:script:update',
    'automation:script:delete',
    'automation:script:publish',
    'automation:job:run',
    'automation:job:view',
    'automation:job:cancel',
    'automation:job:preempt',
    'automation:action:shell',
    'automation:schedule:manage',
    'automation:artifact:download',
    'automation:webhook:manage',
    'agent:run',
    'agent:run:view',
    'agent:model:manage'
  );

DELETE FROM permissions
WHERE code IN (
  'automation:script:list',
  'automation:script:view',
  'automation:script:create',
  'automation:script:update',
  'automation:script:delete',
  'automation:script:publish',
  'automation:job:run',
  'automation:job:view',
  'automation:job:cancel',
  'automation:job:preempt',
  'automation:action:shell',
  'automation:schedule:manage',
  'automation:artifact:download',
  'automation:webhook:manage',
  'agent:run',
  'agent:run:view',
  'agent:model:manage'
);

ALTER TABLE permissions DROP CONSTRAINT IF EXISTS permissions_code_check;
ALTER TABLE permissions ADD CONSTRAINT permissions_code_check CHECK (
    code ~ '^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$'
    OR code = 'dashboard:view'
);

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '2508147dcf7b88eb3a2c947b1f25b7a917112381741d2024b2c09818ba9a5b29'
  AND created_at = 1787155200000;
