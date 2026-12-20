-- Deployment license file. One active row; importing another deactivates the previous one.
CREATE TABLE platform_licenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id uuid NOT NULL,
  payload_json jsonb NOT NULL,
  signature text NOT NULL,
  imported_by uuid REFERENCES users(id) ON DELETE SET NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX platform_licenses_one_active ON platform_licenses (active) WHERE active;

INSERT INTO permissions (code, name) VALUES
  ('system:license:view', 'system:license:view'),
  ('system:license:manage', 'system:license:manage'),
  ('system:mobile:manage', 'system:mobile:manage')
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, updated_at = now();

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code IN (
  'system:license:view',
  'system:license:manage',
  'system:mobile:manage'
)
WHERE r.code = 'super_admin'
ON CONFLICT DO NOTHING;

INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort)
SELECT id, 'page', 'nav.license', '/system/license', 'key',
       'system:license:view', 80
FROM menus
WHERE name_key = 'nav.system' AND type = 'group'
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/system/license');

INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort)
SELECT id, 'page', 'nav.mobile', '/system/mobile', 'smartphone',
       'system:mobile:manage', 90
FROM menus
WHERE name_key = 'nav.system' AND type = 'group'
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/system/mobile');
