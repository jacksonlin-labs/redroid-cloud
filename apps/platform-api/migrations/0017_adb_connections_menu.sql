-- ADB endpoints, the public keys that authenticate them and the settings that
-- govern their lifetime are one page now: three sidebar entries for one job
-- meant an operator had to know which of them held the control they wanted.
INSERT INTO menus (parent_id, type, name_key, path, permission_code, sort)
SELECT NULL, 'page', 'nav.adbConnections', '/cloud/adb',
       'control:remote-adb:create', 40
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path = '/cloud/adb');

DELETE FROM menus WHERE path IN ('/system/settings', '/account/adb-keys');
