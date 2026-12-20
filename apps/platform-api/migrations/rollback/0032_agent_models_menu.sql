DELETE FROM menus WHERE path = '/automation/agent-models';

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '71c7ab944b43e35c82d0b973c48ac3d2615753c77f2c4f9ade2941c3b2506c35'
  AND created_at = 1787187600000;
