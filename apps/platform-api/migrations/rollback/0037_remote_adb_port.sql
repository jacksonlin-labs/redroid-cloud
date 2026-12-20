DROP INDEX IF EXISTS device_bindings_remote_adb_port_uidx;
ALTER TABLE device_bindings DROP CONSTRAINT IF EXISTS device_bindings_remote_adb_port_chk;
ALTER TABLE device_bindings DROP COLUMN IF EXISTS remote_adb_port;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '856c7f644c66027cfe67f957da57747f6243ccc45b9c5c5729b52158d96583b1'
  AND created_at = 1787205600000;
