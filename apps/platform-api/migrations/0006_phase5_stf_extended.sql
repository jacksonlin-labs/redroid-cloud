CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name varchar(128) NOT NULL,
  token_prefix varchar(16) NOT NULL,
  token_hash varchar(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(scopes) = 'array')
);
CREATE INDEX api_tokens_user_active_idx ON api_tokens(user_id, created_at DESC)
  WHERE revoked_at IS NULL;

CREATE TABLE user_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  value_json jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE device_capability_observations (
  device_binding_id uuid NOT NULL REFERENCES device_bindings(id) ON DELETE RESTRICT,
  capability varchar(64) NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('supported','unsupported','unknown','stale')),
  source varchar(32) NOT NULL CHECK (source IN ('stf-worker','stf-rest','controller','policy')),
  observed_at timestamptz,
  stale_at timestamptz,
  stable_error_code varchar(128),
  PRIMARY KEY (device_binding_id, capability),
  CHECK ((state IN ('unknown','stale')) OR observed_at IS NOT NULL)
);

INSERT INTO feature_flags (key, enabled, config_json) VALUES
  ('workspace.logcat', false, '{"maxEntries":10000,"maxBytes":8388608,"exportMaxBytes":33554432}'::jsonb),
  ('workspace.screenshot', false, '{"retentionSeconds":1800,"maxItems":50,"maxBytes":33554432}'::jsonb),
  ('workspace.files', false, '{"roots":["/storage/emulated/0"],"maxDownloadBytes":536870912,"timeoutSeconds":120,"concurrency":1}'::jsonb),
  ('workspace.advanced-input', false, '{}'::jsonb),
  ('stf.remote-adb', false, '{"ttlSeconds":300,"concurrency":1}'::jsonb),
  ('workspace.port-forward', false, '{"allowedHosts":["127.0.0.1","localhost"],"maxForwards":10}'::jsonb),
  ('workspace.reboot', false, '{}'::jsonb),
  ('workspace.store-account', false, '{"addMode":"vault-required"}'::jsonb),
  ('workspace.device-settings', false, '{}'::jsonb),
  ('workspace.info', false, '{"staleSeconds":300}'::jsonb),
  ('platform.api-tokens', false, '{}'::jsonb),
  ('stf.adb-keys', false, '{}'::jsonb),
  ('platform.announcement', false, '{}'::jsonb),
  ('ui.preferences', false, '{}'::jsonb),
  ('stf.stale-device-cleanup', false, '{}'::jsonb),
  ('ui.about', false, '{}'::jsonb)
ON CONFLICT (key) DO NOTHING;

UPDATE menus SET feature_flag = 'stf.adb-keys'
WHERE path = '/account/adb-keys' AND feature_flag = 'stf.identities';

INSERT INTO menus (type, name_key, path, icon, permission_code, sort, feature_flag)
SELECT v.* FROM (VALUES
  ('page', 'nav.apiTokens', '/account/api-tokens', 'key-round', 'system:api-token:list', 26, 'platform.api-tokens'),
  ('page', 'nav.platformSettings', '/system/settings', 'settings', 'system:setting:list', 87, 'ui.preferences'),
  ('page', 'nav.helpVersion', '/help', 'circle-help', 'dashboard:view', 99, 'ui.about')
) AS v(type, name_key, path, icon, permission_code, sort, feature_flag)
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE menus.name_key = v.name_key);

COMMENT ON TABLE api_tokens IS 'Platform API tokens: the secret is returned once; only a SHA-256 hash and non-secret prefix are stored.';
COMMENT ON TABLE user_preferences IS 'Non-secret per-user presentation preferences; credentials and control contents are forbidden.';
COMMENT ON TABLE device_capability_observations IS 'Per-device capability facts with explicit unsupported/unknown/stale states and reprobe convergence.';
