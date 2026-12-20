-- 设备画像 joins the 镜像实例 group next to 硬件配置 and 网络配置: it is the same
-- kind of decision - a shared template an instance is created from - and it
-- belongs beside them rather than in a page of its own elsewhere.

-- The two device-catalog permission codes are new in this release. Migrations
-- run before sync-permissions, so the menu's permission_code foreign key would
-- point at a row that does not exist yet. Seed them here; sync-permissions
-- stays the maintainer and re-applies them idempotently. Earlier menu
-- migrations did not need this because they referenced permissions an earlier
-- release had already inserted - this is the first menu to introduce its own.
INSERT INTO permissions (code, name)
VALUES ('catalog:device:list', 'catalog:device:list'),
       ('catalog:device:update', 'catalog:device:update')
ON CONFLICT (code) DO NOTHING;

INSERT INTO menus (parent_id, type, name_key, path, permission_code, sort)
SELECT NULL, 'page', 'nav.devices', '/resources/devices',
       'catalog:device:list', 33
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path = '/resources/devices');
