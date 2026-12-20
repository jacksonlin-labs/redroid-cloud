DELETE FROM role_permissions rp
USING permissions p
WHERE rp.permission_id = p.id
  AND p.code = 'control:file:upload';

DELETE FROM permissions WHERE code = 'control:file:upload';

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '5768fe4506f90285a78c3d2212658f9b8f6f43f78157612ccec6969e5ffebc01'
  AND created_at = 1786503600000;
