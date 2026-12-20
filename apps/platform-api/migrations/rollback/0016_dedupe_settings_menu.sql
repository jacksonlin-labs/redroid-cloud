INSERT INTO menus (parent_id, type, name_key, path, permission_code, sort)
SELECT NULL, 'page', 'nav.platformSettings', '/system/settings',
       'system:setting:list', 87
WHERE NOT EXISTS (
  SELECT 1 FROM menus WHERE name_key = 'nav.platformSettings'
);
