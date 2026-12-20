-- STF records that a remote ADB endpoint is bound, but not when it was bound
-- or when its timer will fire, so an expiry can only come from the side that
-- asked for it. The endpoint is a property of device ownership, which is what
-- a control session record is, so it belongs on that row rather than in a
-- table of its own.
--
-- Both columns are nullable and are cleared on revoke: NULL means "no endpoint,
-- or one this platform did not open", and the UI shows nothing rather than
-- inventing a deadline.
ALTER TABLE control_session_records
  ADD COLUMN IF NOT EXISTS adb_opened_at timestamptz,
  ADD COLUMN IF NOT EXISTS adb_expires_at timestamptz;
