-- Restores the structure 0037 left behind, not the data: stf_identities comes
-- back empty (releases since SR-T28 LEFT JOIN it), stf_key_ref, stf_group_id
-- and stf_booking_id come back NULL, and both flags come back disabled. The
-- dropped rows are only in the pre-deploy backup. stf_serial is refilled from
-- adb_serial, which held the same value in every row.
-- Run in one transaction, as the platform's own database role so the
-- recreated table has the same owner (api.env DATABASE_URL, not postgres):
-- psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f <this file>.
ALTER TABLE device_bindings RENAME COLUMN adb_seen_at TO stf_seen_at;
ALTER TABLE device_bindings ADD COLUMN stf_serial varchar(255);
UPDATE device_bindings SET stf_serial = adb_serial;
ALTER TABLE device_bindings ALTER COLUMN stf_serial SET NOT NULL;
ALTER TABLE device_bindings
  ADD CONSTRAINT device_bindings_stf_serial_key UNIQUE (stf_serial);
ALTER TABLE control_session_records
  ADD COLUMN stf_group_id varchar(255),
  ADD COLUMN stf_booking_id varchar(255);
ALTER TABLE adb_public_keys ADD COLUMN stf_key_ref varchar(255);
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
INSERT INTO feature_flags (key, enabled) VALUES
  ('stf.identities', false),
  ('stf.stale-device-cleanup', false)
ON CONFLICT (key) DO NOTHING;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '1fdbfd7a3dd6ae73818fed407332179f8ad59653d98fd1b4a40dccd39b9170aa'
  AND created_at = 1787209200000;
