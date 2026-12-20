-- `nav.settings` is already the app shell's own settings affordance, so the
-- menu row needs a key of its own or the two render with the same label. The
-- page also belongs beside the cloud-phone pages rather than under system
-- administration: the only thing it configures is the remote ADB endpoint.
UPDATE menus
SET name_key = 'nav.adbSettings',
    parent_id = (SELECT id FROM menus WHERE name_key = 'nav.deviceUse'),
    sort = 60
WHERE name_key = 'nav.settings' AND path = '/system/settings';

INSERT INTO menus (parent_id, type, name_key, path, permission_code, sort)
SELECT (SELECT id FROM menus WHERE name_key = 'nav.deviceUse'),
       'page', 'nav.adbSettings', '/system/settings', 'system:setting:list', 60
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path = '/system/settings');
