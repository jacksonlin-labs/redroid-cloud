DROP INDEX IF EXISTS agent_runs_queued_idx;

ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS control_session_id;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '2faf75becc844811c41969eb11bf21e26671acaa6a6ddd849074e216fbbe68e9'
  AND created_at = 1787176800000;
