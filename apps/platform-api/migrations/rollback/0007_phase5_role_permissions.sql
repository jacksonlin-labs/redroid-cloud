-- Compatibility rollback only: remove Phase 5 grants from non-super roles.
-- The permission dictionary and super_admin mappings predate this migration on
-- upgraded installations and are intentionally preserved.
DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND r.code IN ('platform_admin', 'operator', 'developer')
  AND p.code IN (
    'control:logcat:view','control:logcat:export',
    'control:screenshot:capture','control:screenshot:download',
    'control:file:list','control:file:download',
    'control:remote-adb:create','control:remote-adb:revoke',
    'control:port-forward:list','control:port-forward:update',
    'control:device:reboot','control:automation:store-account',
    'control:automation:device-settings','control:info:view',
    'system:api-token:list','system:api-token:create','system:api-token:revoke'
  );

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '5aff7d05d725f7d8b2cdd5618e23812b5cc810f3f4ca4951c08d54feb5e42c85'
  AND created_at = 1786496400000;
