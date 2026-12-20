DELETE FROM menus WHERE path = '/cloud/adb';

INSERT INTO menus (parent_id, type, name_key, path, permission_code, sort)
SELECT NULL, 'page', 'nav.adbKeys', '/account/adb-keys', 'system:adb-key:list', 40
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path = '/account/adb-keys');

INSERT INTO menus (parent_id, type, name_key, path, permission_code, sort)
SELECT NULL, 'page', 'nav.adbSettings', '/system/settings', 'system:setting:list', 60
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path = '/system/settings');
