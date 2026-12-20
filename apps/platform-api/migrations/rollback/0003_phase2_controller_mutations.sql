-- MANUAL DISASTER-RECOVERY ROLLBACK ONLY.
-- Refuse to discard mutation/audit evidence during an ordinary application rollback.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM controller_mutation_requests LIMIT 1) THEN
    RAISE EXCEPTION 'controller mutation evidence exists; preserve it and use app rollback compatibility';
  END IF;
END $$;
DROP TABLE IF EXISTS controller_mutation_requests;
DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'e354715cc96f61ff1895a877c29dd7ea4f7093cb9b1579fdc255fa25c07476fd'
  AND created_at = 1786348800000;
