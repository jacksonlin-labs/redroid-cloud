INSERT INTO permissions (code, name) VALUES
  ('control:file:upload', 'control:file:upload')
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, updated_at = now();

WITH grants(role_code) AS (
  VALUES ('super_admin'), ('platform_admin'), ('operator'), ('developer')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM grants g
JOIN roles r ON r.code = g.role_code
JOIN permissions p ON p.code = 'control:file:upload'
ON CONFLICT DO NOTHING;
