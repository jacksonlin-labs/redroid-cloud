-- SR-T39 (03 §8.3): STF's tables and columns. Nothing reads them since the
-- platform lease (SR-T28) and the bridge's STF removal (SR-T37).
--
-- device_bindings.adb_serial has existed since 0004 and every write stored
-- the same value in it and in stf_serial, so stf_serial is dropped rather
-- than renamed; its UNIQUE constraint goes with it. Should a row ever
-- disagree, stop here instead of losing the STF value.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM device_bindings WHERE adb_serial IS DISTINCT FROM stf_serial
  ) THEN
    RAISE EXCEPTION 'SR-T39: device_bindings.adb_serial differs from stf_serial';
  END IF;
END
$$;
DROP TABLE stf_identities;
ALTER TABLE adb_public_keys DROP COLUMN stf_key_ref;
ALTER TABLE control_session_records
  DROP COLUMN stf_group_id,
  DROP COLUMN stf_booking_id;
ALTER TABLE device_bindings DROP COLUMN stf_serial;
ALTER TABLE device_bindings RENAME COLUMN stf_seen_at TO adb_seen_at;
DELETE FROM feature_flags
WHERE key IN ('stf.identities', 'stf.stale-device-cleanup');
