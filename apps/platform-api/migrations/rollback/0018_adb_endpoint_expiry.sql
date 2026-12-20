ALTER TABLE control_session_records
  DROP COLUMN IF EXISTS adb_opened_at,
  DROP COLUMN IF EXISTS adb_expires_at;
