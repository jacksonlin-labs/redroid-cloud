-- MANUAL DISASTER-RECOVERY ROLLBACK ONLY. Ordinary rollback disables Phase 3 flags.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM control_session_records LIMIT 1)
     OR EXISTS (SELECT 1 FROM stf_group_links LIMIT 1)
     OR EXISTS (SELECT 1 FROM platform_operations LIMIT 1) THEN
    RAISE EXCEPTION 'Phase 3 mapping/session/audit evidence exists; preserve it and use application rollback';
  END IF;
END $$;
DROP TABLE IF EXISTS control_tickets;
DROP TABLE IF EXISTS control_session_records;
DROP TABLE IF EXISTS stf_group_links;
DROP TABLE IF EXISTS device_bindings;
DROP TABLE IF EXISTS adb_public_keys;
DROP TABLE IF EXISTS stf_identities;
DROP TABLE IF EXISTS platform_operations;
DROP TABLE IF EXISTS feature_flags;
DELETE FROM drizzle.__drizzle_migrations
-- The second hash is the same migration after it learned to insert the
-- permission rows its menus reference (fresh databases only).
WHERE hash IN (
    '60078fdac6cdeab85ad9355c6c89e9f1350bf740b9cad7fa881440a50596c1f0',
    'abbcbf7a7df2e42f89f77ffad8ecedd317957d61ac51072cfc88bc7e71a1b2cb'
  )
  AND created_at = 1786377600000;
