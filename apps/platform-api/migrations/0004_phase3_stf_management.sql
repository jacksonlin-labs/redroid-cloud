CREATE TABLE stf_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  kind varchar(16) NOT NULL CHECK (kind IN ('system_owner', 'shadow')),
  stf_email varchar(255) NOT NULL UNIQUE,
  stf_name varchar(128) NOT NULL,
  stf_external_id varchar(255),
  secret_ref varchar(512),
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled', 'error')),
  last_reconciled_at timestamptz,
  last_error_code varchar(128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform_user_id)
);
CREATE UNIQUE INDEX stf_identities_system_owner_uidx ON stf_identities(kind) WHERE kind = 'system_owner';

CREATE TABLE adb_public_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title varchar(128) NOT NULL,
  fingerprint varchar(128) NOT NULL,
  public_key text NOT NULL CHECK (public_key !~ 'PRIVATE KEY'),
  stf_key_ref varchar(255),
  sync_status varchar(16) NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'delete_pending', 'error')),
  last_error_code varchar(128),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, fingerprint)
);

CREATE TABLE device_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  controller_instance_id varchar(128) NOT NULL UNIQUE,
  logical_serial varchar(128) NOT NULL,
  adb_serial varchar(255) NOT NULL UNIQUE,
  stf_serial varchar(255) NOT NULL UNIQUE,
  binding_status varchar(16) NOT NULL DEFAULT 'pending' CHECK (binding_status IN ('pending', 'active', 'detached', 'conflict')),
  controller_seen_at timestamptz,
  stf_seen_at timestamptz,
  last_reconciled_at timestamptz,
  last_error_code varchar(128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stf_group_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stf_group_id varchar(255) NOT NULL UNIQUE,
  display_name varchar(128) NOT NULL,
  group_class varchar(32) NOT NULL,
  technical_owner_identity_id uuid NOT NULL REFERENCES stf_identities(id) ON DELETE RESTRICT,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  link_status varchar(16) NOT NULL DEFAULT 'pending' CHECK (link_status IN ('pending', 'active', 'delete_pending', 'deleted', 'conflict')),
  last_reconciled_at timestamptz,
  last_error_code varchar(128),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE control_session_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  web_session_id uuid NOT NULL REFERENCES web_sessions(id) ON DELETE RESTRICT,
  device_binding_id uuid NOT NULL REFERENCES device_bindings(id) ON DELETE RESTRICT,
  stf_group_id varchar(255),
  stf_booking_id varchar(255),
  bridge_session_ref varchar(255),
  mode varchar(16) NOT NULL CHECK (mode IN ('control', 'read_only')),
  status varchar(16) NOT NULL CHECK (status IN ('requested','acquiring','active','reconnecting','releasing','released','failed','orphaned')),
  reason varchar(255),
  started_at timestamptz,
  last_heartbeat_at timestamptz,
  released_at timestamptz,
  release_actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  last_error_code varchar(128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX control_session_active_device_uidx ON control_session_records(device_binding_id)
  WHERE status IN ('requested','acquiring','active','reconnecting','releasing');
CREATE INDEX control_session_user_status_idx ON control_session_records(user_id, status);

CREATE TABLE control_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_record_id uuid NOT NULL REFERENCES control_session_records(id) ON DELETE RESTRICT,
  ticket_hash varchar(64) NOT NULL UNIQUE CHECK (ticket_hash ~ '^[a-f0-9]{64}$'),
  web_session_id uuid NOT NULL REFERENCES web_sessions(id) ON DELETE RESTRICT,
  capabilities jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type varchar(64) NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_type varchar(64) NOT NULL,
  target_id varchar(255) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','running','retry','compensating','succeeded','failed','canceled')),
  idempotency_key varchar(128) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  current_step varchar(64) NOT NULL,
  attempt integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  external_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_error_code varchar(128),
  last_error_detail_redacted text,
  correlation_id varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (actor_id, type, idempotency_key)
);
CREATE INDEX platform_operations_reconcile_idx ON platform_operations(status, next_attempt_at);

CREATE TABLE feature_flags (
  key varchar(128) PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  scope varchar(16) NOT NULL DEFAULT 'global' CHECK (scope IN ('global','role','user')),
  scope_id uuid,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feature_flags_scope_idx ON feature_flags(scope, scope_id);

INSERT INTO feature_flags (key, enabled) VALUES
  ('stf.devices', false),
  ('stf.identities', false),
  ('stf.groups', false),
  ('stf.group-write', false),
  ('stf.bookings', false),
  ('stf.booking-write', false),
  ('stf.control', false)
ON CONFLICT (key) DO NOTHING;

-- On a fresh database no permission rows exist yet (sync-permissions and seed
-- run after migrations), and menus.permission_code is a foreign key. Insert
-- the codes these rows - and 0006's, whose file hash /health/ready pins, so it
-- cannot be edited - reference first; sync-permissions stays the maintainer.
INSERT INTO permissions (code, name)
VALUES ('cloud:instance:list', 'cloud:instance:list'),
       ('cloud:group:list', 'cloud:group:list'),
       ('cloud:booking:list', 'cloud:booking:list'),
       ('control:session:list', 'control:session:list'),
       ('system:adb-key:list', 'system:adb-key:list'),
       ('system:api-token:list', 'system:api-token:list'),
       ('system:setting:list', 'system:setting:list'),
       ('dashboard:view', 'dashboard:view')
ON CONFLICT (code) DO NOTHING;

INSERT INTO menus (type, name_key, path, icon, permission_code, sort, feature_flag)
SELECT v.* FROM (VALUES
  ('page', 'nav.pool', '/cloud/pool', 'smartphone', 'cloud:instance:list', 21, 'stf.devices'),
  ('page', 'nav.groups', '/cloud/groups', 'layers', 'cloud:group:list', 22, 'stf.groups'),
  ('page', 'nav.bookings', '/cloud/bookings', 'calendar-clock', 'cloud:booking:list', 23, 'stf.bookings'),
  ('page', 'nav.controlSessions', '/control/sessions', 'radio', 'control:session:list', 24, 'stf.control'),
  ('page', 'nav.adbKeys', '/account/adb-keys', 'key', 'system:adb-key:list', 25, 'stf.identities')
) AS v(type, name_key, path, icon, permission_code, sort, feature_flag)
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE menus.name_key = v.name_key);

COMMENT ON TABLE stf_identities IS 'Platform references to STF v3.7.9 identities; secret_ref is opaque and secrets remain Bridge-owned.';
COMMENT ON TABLE device_bindings IS 'Reference mapping only; Controller and STF retain their runtime facts.';
COMMENT ON TABLE stf_group_links IS 'No foreign key or cascade to Controller instances by design.';
