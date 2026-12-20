-- An endpoint the operator pinned open: no deadline, and the session holding
-- it is not released when the console stops beating. It lives on the same row
-- as the window it overrides, and is cleared with it on revoke or release.
ALTER TABLE control_session_records
  ADD COLUMN IF NOT EXISTS adb_permanent boolean NOT NULL DEFAULT false;
