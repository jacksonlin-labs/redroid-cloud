ALTER TABLE agent_model_configs
    DROP CONSTRAINT IF EXISTS agent_model_configs_provider_check;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '4a5ae9da928a649638a607c2de2f3e9b02ff1b58d4e5ac0c7e3789eb4ce3be67'
  AND created_at = 1787162400000;
