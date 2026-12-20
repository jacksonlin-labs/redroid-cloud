DELETE FROM role_permissions rp
USING permissions p
WHERE rp.permission_id = p.id
  AND p.code IN (
    'control:app:revoke-permission',
    'control:app:clear-data'
  );

DELETE FROM permissions
WHERE code IN (
  'control:app:revoke-permission',
  'control:app:clear-data'
);

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '721053a4f31b9c45f0c7722ffcfb1740214ff19d8a6a5547cb00be767749f288'
  AND created_at = 1787151600000;
