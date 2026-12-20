ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS cancel_requested;

ALTER TABLE agent_steps
    DROP COLUMN IF EXISTS screenshot_ref;

ALTER TABLE agent_steps
    DROP COLUMN IF EXISTS result_summary;

ALTER TABLE agent_steps
    DROP COLUMN IF EXISTS thinking_summary;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'c24bdee9897f315adbbe8dc35fcc7fa477b322d4c712b730898ed3d582b56f66'
  AND created_at = 1787169600000;
