-- SR-T27: the remote-ADB relay port of each device. Allocated on the first
-- open and kept across sessions; cleared when the binding is detached.
ALTER TABLE device_bindings ADD COLUMN remote_adb_port integer;
ALTER TABLE device_bindings ADD CONSTRAINT device_bindings_remote_adb_port_chk
  CHECK (remote_adb_port IS NULL OR remote_adb_port BETWEEN 1024 AND 65535);
CREATE UNIQUE INDEX device_bindings_remote_adb_port_uidx
  ON device_bindings (remote_adb_port) WHERE remote_adb_port IS NOT NULL;
