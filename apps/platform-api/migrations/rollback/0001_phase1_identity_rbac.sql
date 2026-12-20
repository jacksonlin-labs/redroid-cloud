-- MANUAL DISASTER-RECOVERY ROLLBACK ONLY.
-- Stop Platform API writes, preserve pg_dump, and verify no later migration exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1786262400000
  ) THEN
    RAISE EXCEPTION 'Later Drizzle migrations exist; Phase 1 rollback refused';
  END IF;
END $$;
DROP TABLE IF EXISTS system_settings;
DROP TABLE IF EXISTS audit_outbox;
DROP TABLE IF EXISTS platform_audit_events;
DROP TABLE IF EXISTS login_events;
DROP TABLE IF EXISTS web_sessions;
DROP TABLE IF EXISTS menus;
DROP TABLE IF EXISTS role_permissions;
DROP TABLE IF EXISTS user_roles;
DROP TABLE IF EXISTS permissions;
DROP TABLE IF EXISTS roles;
DROP TABLE IF EXISTS users;
DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'ad69198a8bee0da5ba9d645a2a3b2249bf57045a5cb881664ebfca0cd4d2c58d'
  AND created_at = 1786262400000;
-- pgcrypto is shared infrastructure and is intentionally retained.
