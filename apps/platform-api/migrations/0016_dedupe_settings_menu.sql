-- `/system/settings` had a placeholder row (`nav.platformSettings`) long before
-- the page existed, which is why the path sat in the web's hidden-paths list.
-- Migration 0013 then added a second row for the same path. The client keys
-- navigation by path, so the duplicate does not render twice — it renders the
-- wrong one: the placeholder sorts later and wins, and it has no translation,
-- so the sidebar shows the raw key.
DELETE FROM menus
WHERE path = '/system/settings' AND name_key = 'nav.platformSettings';

-- Migration 0015 tried to parent this row under `nav.deviceUse`, which is not a
-- menus row at all — the cloud-phone and resource groups exist only in the web
-- projection, which regroups by path. A top-level row is correct here.
UPDATE menus SET parent_id = NULL, sort = 60
WHERE path = '/system/settings' AND name_key = 'nav.adbSettings';
