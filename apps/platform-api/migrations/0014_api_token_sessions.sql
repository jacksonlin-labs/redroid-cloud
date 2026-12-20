-- An API token carries scopes that are a subset of its owner's permissions.
-- Exchanging one for a session has to carry that subset with it, or a token
-- minted for a single narrow job would authenticate as the whole user — the
-- scope would be decoration. NULL means "an interactive login", which is
-- bounded by the user's permissions alone.
ALTER TABLE web_sessions ADD COLUMN IF NOT EXISTS scopes jsonb;

COMMENT ON COLUMN web_sessions.scopes IS
  'Permission subset for sessions minted from an API token; NULL for interactive logins.';
