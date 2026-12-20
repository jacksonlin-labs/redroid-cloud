ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS takeover_requested;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'c175cb112be163ee651e6bd1cf8fd9c4a55c3a35316e8ef46786626e2b1c19c0'
  AND created_at = 1787191200000;
