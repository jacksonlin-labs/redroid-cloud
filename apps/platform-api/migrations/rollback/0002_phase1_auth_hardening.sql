-- MANUAL DISASTER-RECOVERY ROLLBACK ONLY.
-- Stop Platform API writes, preserve pg_dump, and verify no later migration exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1786266000000
  ) THEN
    RAISE EXCEPTION 'Later Drizzle migrations exist; Phase 1 auth hardening rollback refused';
  END IF;
END $$;

DROP TABLE IF EXISTS login_rate_limits;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'b935d7d5ae41ecb2bb39e06ff669e754012c2f31a8a7fa6c5380305945927a1e'
  AND created_at = 1786266000000;
