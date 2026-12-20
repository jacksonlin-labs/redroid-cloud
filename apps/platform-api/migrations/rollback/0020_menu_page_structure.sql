-- Only the structural change is undone here: pages go back to the top level.
-- The retired permission codes and removed page rows are not restored. An older
-- release's /health/ready requires every code it declares, so after
-- scripts/release/switch.sh back to one, run that release's
-- dist/db/sync-permissions.js (or restore the pre-deploy dump) or its API
-- stays at 503 PLATFORM_NOT_READY. Role grants of the retired codes are gone
-- either way; sync-permissions restores them for the built-in roles only.
UPDATE menus SET parent_id = NULL, visible = true
WHERE parent_id IN (
  SELECT id FROM menus
  WHERE type = 'group'
    AND name_key IN ('nav.deviceUse', 'nav.resourceManagement')
);
DELETE FROM menus
WHERE type = 'group'
  AND name_key IN ('nav.deviceUse', 'nav.resourceManagement');
UPDATE menus SET parent_id = (SELECT id FROM menus WHERE name_key = 'nav.system' AND type = 'group')
WHERE path LIKE '/system/%';
