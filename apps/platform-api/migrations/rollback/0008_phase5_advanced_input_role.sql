DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND r.code IN ('platform_admin', 'operator', 'developer')
  AND p.code = 'control:input:send';

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'fce76a281b07c8a99fe896651e4f5800d99a478e7415a184ab14ef2ed806baa8'
  AND created_at = 1786500000000;
