-- One-time mobile pairing codes. Only the SHA-256 of the code is stored.
CREATE TABLE mobile_pairings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_sha256 bytea NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  web_session_id uuid NOT NULL REFERENCES web_sessions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_device_name varchar(64),
  consumed_token_id uuid
);
CREATE INDEX mobile_pairings_user_idx ON mobile_pairings (user_id, created_at DESC);
