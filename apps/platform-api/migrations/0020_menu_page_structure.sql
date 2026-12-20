-- The menus table had drifted from the console: rows for pages that were
-- removed or never built (系统状态, 资源清单, /help, API token and ADB key pages,
-- the old settings and versions pages), no rows for the 云手机 and 镜像实例
-- groups the sidebar actually shows, and permission codes no route or page
-- checks. This migration makes the table describe the sidebar as it is, so the
-- menu page and the permission catalog show what an operator can reach.

-- 1. Rows for pages that no longer exist.
DELETE FROM menus
WHERE path IN (
  '/ops/system',
  '/ops/inventory',
  '/help',
  '/account/api-tokens',
  '/account/adb-keys',
  '/system/settings',
  '/resources/versions'
);

-- 2. Permission codes nothing enforces. Menus reference permissions with
--    ON DELETE RESTRICT and so do role grants, so both go first; custom roles
--    lose the grant along with the built-in ones.
DELETE FROM menus
WHERE permission_code IN (
  'cloud:instance:reclaim',
  'cloud:instance:force-lifecycle',
  'cloud:instance:export',
  'cloud:group:resolve-conflicts',
  'cloud:booking:view',
  'ops:inventory:view',
  'ops:system:view',
  'ops:metrics:view',
  'system:role:delete',
  'system:menu:delete',
  'system:audit:export',
  'system:adb-key:delete'
);

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code IN (
    'cloud:instance:reclaim',
    'cloud:instance:force-lifecycle',
    'cloud:instance:export',
    'cloud:group:resolve-conflicts',
    'cloud:booking:view',
    'ops:inventory:view',
    'ops:system:view',
    'ops:metrics:view',
    'system:role:delete',
    'system:menu:delete',
    'system:audit:export',
    'system:adb-key:delete'
  )
);

DELETE FROM permissions
WHERE code IN (
  'cloud:instance:reclaim',
  'cloud:instance:force-lifecycle',
  'cloud:instance:export',
  'cloud:group:resolve-conflicts',
  'cloud:booking:view',
  'ops:inventory:view',
  'ops:system:view',
  'ops:metrics:view',
  'system:role:delete',
  'system:menu:delete',
  'system:audit:export',
  'system:adb-key:delete'
);

-- API tokens store their scopes as a JSON array of codes; drop the retired
-- ones so a token's scope list only names permissions that exist.
UPDATE api_tokens
SET scopes = (
  SELECT coalesce(jsonb_agg(scope), '[]'::jsonb)
  FROM jsonb_array_elements_text(scopes) AS scope
  WHERE scope NOT IN (
    'cloud:instance:reclaim',
    'cloud:instance:force-lifecycle',
    'cloud:instance:export',
    'cloud:group:resolve-conflicts',
    'cloud:booking:view',
    'ops:inventory:view',
    'ops:system:view',
    'ops:metrics:view',
    'system:role:delete',
    'system:menu:delete',
    'system:audit:export',
    'system:adb-key:delete'
  )
)
WHERE jsonb_typeof(scopes) = 'array';

-- 3. The sidebar's groups as real rows. The web still regroups by path, so
--    these only make the menu page match what the sidebar shows.
INSERT INTO menus (parent_id, type, name_key, path, icon, sort)
SELECT NULL, 'group', 'nav.deviceUse', NULL, 'smartphone', 20
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE name_key = 'nav.deviceUse');

INSERT INTO menus (parent_id, type, name_key, path, icon, sort)
SELECT NULL, 'group', 'nav.resourceManagement', NULL, 'layers', 30
WHERE NOT EXISTS (
  SELECT 1 FROM menus WHERE name_key = 'nav.resourceManagement'
);

INSERT INTO menus (parent_id, type, name_key, path, icon, sort)
SELECT NULL, 'group', 'nav.system', NULL, 'settings', 90
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE name_key = 'nav.system');

UPDATE menus SET parent_id = NULL, sort = 10, visible = true
WHERE path = '/';
UPDATE menus SET parent_id = NULL, sort = 20, visible = true
WHERE name_key = 'nav.deviceUse' AND type = 'group';
UPDATE menus SET parent_id = NULL, sort = 30, visible = true
WHERE name_key = 'nav.resourceManagement' AND type = 'group';
UPDATE menus SET parent_id = NULL, sort = 90, visible = true
WHERE name_key = 'nav.system' AND type = 'group';

-- 4. Every page under its group, in sidebar order. Pages reached from another
--    screen rather than from the sidebar (control sessions, task logs,
--    cleanup, controller audit) keep a row but are hidden.
UPDATE menus AS m
SET parent_id = g.id, sort = placement.sort, visible = placement.visible,
    updated_at = now()
FROM (
  VALUES
    ('/cloud/pool',            'nav.deviceUse',          10, true),
    ('/cloud/adb',             'nav.deviceUse',          20, true),
    ('/cloud/groups',          'nav.deviceUse',          30, true),
    ('/cloud/bookings',        'nav.deviceUse',          40, true),
    ('/control/sessions',      'nav.deviceUse',          50, false),
    ('/cloud/instances',       'nav.resourceManagement', 10, true),
    ('/resources/images',      'nav.resourceManagement', 20, true),
    ('/resources/specs',       'nav.resourceManagement', 30, true),
    ('/resources/networks',    'nav.resourceManagement', 40, true),
    ('/resources/devices',     'nav.resourceManagement', 50, true),
    ('/ops/tasks',             'nav.resourceManagement', 60, false),
    ('/ops/cleanup',           'nav.resourceManagement', 70, false),
    ('/ops/controller-audit',  'nav.resourceManagement', 80, false),
    ('/system/users',          'nav.system',             10, true),
    ('/system/roles',          'nav.system',             20, true),
    ('/system/menus',          'nav.system',             30, true),
    ('/system/audit',          'nav.system',             40, true),
    ('/system/login-events',   'nav.system',             50, true)
) AS placement(path, group_key, sort, visible)
JOIN menus AS g ON g.name_key = placement.group_key AND g.type = 'group'
WHERE m.path = placement.path;
