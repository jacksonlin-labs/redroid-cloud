UPDATE menus
SET name_key = 'nav.settings',
    parent_id = (SELECT id FROM menus WHERE name_key = 'nav.system')
WHERE name_key = 'nav.adbSettings' AND path = '/system/settings';
