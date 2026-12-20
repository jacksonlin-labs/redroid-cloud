CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username varchar(64) NOT NULL UNIQUE,
  email varchar(255) NOT NULL UNIQUE,
  password_hash varchar(255) NOT NULL,
  nickname varchar(64),
  avatar varchar(512),
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'locked', 'deleted')),
  authz_version bigint NOT NULL DEFAULT 1 CHECK (authz_version > 0),
  password_change_required boolean NOT NULL DEFAULT false,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_lower_uidx ON users(lower(username));
CREATE UNIQUE INDEX users_email_lower_uidx ON users(lower(email));

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(64) NOT NULL UNIQUE,
  name varchar(128) NOT NULL,
  description text,
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  protected boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(128) NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$' OR code = 'dashboard:view'),
  name varchar(128) NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE RESTRICT,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE menus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES menus(id) ON DELETE SET NULL,
  type varchar(16) NOT NULL CHECK (type IN ('group', 'page', 'external')),
  name_key varchar(128) NOT NULL,
  path varchar(255),
  icon varchar(64),
  permission_code varchar(128) REFERENCES permissions(code) ON DELETE RESTRICT,
  sort integer NOT NULL DEFAULT 0,
  visible boolean NOT NULL DEFAULT true,
  feature_flag varchar(128),
  active_match varchar(255),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'group' AND path IS NULL) OR (type <> 'group' AND path IS NOT NULL))
);
CREATE INDEX menus_parent_sort_idx ON menus(parent_id, sort);

CREATE TABLE web_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash varchar(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  authz_version bigint NOT NULL CHECK (authz_version > 0),
  csrf_secret_hash varchar(64) NOT NULL CHECK (csrf_secret_hash ~ '^[a-f0-9]{64}$'),
  recent_authentication_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason varchar(64),
  ip_hash varchar(64),
  user_agent_summary varchar(255),
  CHECK (idle_expires_at <= absolute_expires_at),
  CHECK ((revoked_at IS NULL AND revoke_reason IS NULL) OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL))
);
CREATE INDEX web_sessions_user_revoked_idx ON web_sessions(user_id, revoked_at);
CREATE INDEX web_sessions_expiry_idx ON web_sessions(idle_expires_at, absolute_expires_at);

CREATE TABLE login_events (
  id bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  account_hash varchar(64) NOT NULL,
  result varchar(32) NOT NULL CHECK (result IN ('succeeded', 'failed')),
  error_code varchar(64),
  request_id varchar(128) NOT NULL,
  correlation_id varchar(128) NOT NULL,
  ip_hash varchar(64),
  user_agent_summary varchar(255)
);

CREATE TABLE platform_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_type varchar(16) NOT NULL CHECK (actor_type IN ('user', 'api_token', 'system')),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_label varchar(128) NOT NULL,
  source varchar(16) NOT NULL CHECK (source IN ('web', 'api', 'worker', 'reconciler')),
  action varchar(128) NOT NULL,
  target_type varchar(64) NOT NULL,
  target_id varchar(128) NOT NULL,
  result varchar(16) NOT NULL CHECK (result IN ('requested', 'succeeded', 'failed', 'denied')),
  request_id varchar(128) NOT NULL,
  correlation_id varchar(128) NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_hash varchar(64),
  user_agent_summary varchar(255),
  retention_class varchar(32) NOT NULL DEFAULT 'security'
);
CREATE INDEX platform_audit_correlation_idx ON platform_audit_events(correlation_id, occurred_at);

CREATE TABLE audit_outbox (
  id bigserial PRIMARY KEY,
  event_type varchar(64) NOT NULL,
  aggregate_type varchar(64) NOT NULL,
  aggregate_id varchar(128) NOT NULL,
  payload_json jsonb NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'publishing', 'published', 'failed')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX audit_outbox_pending_idx ON audit_outbox(status, next_attempt_at);

CREATE TABLE system_settings (
  key varchar(128) PRIMARY KEY,
  value_json jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE web_sessions IS 'Opaque browser sessions; plaintext token and CSRF secret are never persisted.';
COMMENT ON TABLE platform_audit_events IS 'Metadata only; passwords, tokens, clipboard, shell, screen and raw authorization are forbidden.';
