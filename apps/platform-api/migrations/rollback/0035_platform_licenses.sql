DELETE FROM menus WHERE path IN ('/system/license', '/system/mobile');

DELETE FROM role_permissions rp
USING permissions p
WHERE rp.permission_id = p.id
  AND p.code IN (
    'system:license:view',
    'system:license:manage',
    'system:mobile:manage'
  );

DELETE FROM permissions
WHERE code IN (
  'system:license:view',
  'system:license:manage',
  'system:mobile:manage'
);

DROP TABLE IF EXISTS platform_licenses;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'bc43f226685ba59c6e0ba5fd6d602443ecfaf8b2c25a2d6de45237ce1cfd57cb'
  AND created_at = 1787198400000;
