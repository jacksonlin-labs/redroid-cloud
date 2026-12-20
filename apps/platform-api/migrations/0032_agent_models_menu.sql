-- Agent model configs get a console page: an operator enters the provider's API
-- key there instead of calling the API by hand. The key stays write-only; the
-- page only ever sees its mask.
INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort)
SELECT id, 'page', 'nav.agentModels', '/automation/agent-models', 'key-round',
       'agent:model:manage', 50
FROM menus
WHERE name_key = 'nav.automation' AND type = 'group'
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/automation/agent-models');
