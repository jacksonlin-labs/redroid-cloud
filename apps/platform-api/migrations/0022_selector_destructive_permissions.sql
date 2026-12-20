INSERT INTO permissions (code, name) VALUES
  ('control:app:revoke-permission', 'control:app:revoke-permission'),
  ('control:app:clear-data', 'control:app:clear-data')
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, updated_at = now();

WITH grants(role_code) AS (
  VALUES ('super_admin'), ('platform_admin'), ('operator'), ('developer')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM grants g
JOIN roles r ON r.code = g.role_code
JOIN permissions p ON p.code IN (
  'control:app:revoke-permission',
  'control:app:clear-data'
)
ON CONFLICT DO NOTHING;
