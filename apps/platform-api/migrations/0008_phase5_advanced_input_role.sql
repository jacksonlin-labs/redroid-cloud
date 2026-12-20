WITH grants(role_code) AS (
  VALUES ('platform_admin'), ('operator'), ('developer')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM grants g
JOIN roles r ON r.code = g.role_code
JOIN permissions p ON p.code = 'control:input:send'
ON CONFLICT DO NOTHING;

