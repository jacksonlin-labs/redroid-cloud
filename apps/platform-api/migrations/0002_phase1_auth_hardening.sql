CREATE TABLE login_rate_limits (
  key_hash varchar(64) PRIMARY KEY CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0),
  blocked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_rate_limits_cleanup_idx ON login_rate_limits(updated_at);

COMMENT ON TABLE login_rate_limits IS 'Shared hashed account/IP login attempt buckets; raw account and IP values are never persisted.';
