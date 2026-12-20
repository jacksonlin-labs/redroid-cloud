-- The settings page is reachable by URL as soon as the release lands, but the
-- sidebar is driven by rows in `menus`, and `seed.js` never runs on a deployed
-- environment (it resets the super_admin password). The row therefore has to
-- arrive with the migration or the page exists without a way in.
INSERT INTO menus (parent_id, type, name_key, path, permission_code, sort)
SELECT id, 'page', 'nav.settings', '/system/settings', 'system:setting:list', 60
FROM menus
WHERE name_key = 'nav.system'
  AND NOT EXISTS (SELECT 1 FROM menus child WHERE child.name_key = 'nav.settings');
