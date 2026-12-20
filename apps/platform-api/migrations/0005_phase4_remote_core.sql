ALTER TABLE control_tickets
  ADD COLUMN authz_version integer NOT NULL DEFAULT 1,
  ADD COLUMN correlation_id varchar(128) NOT NULL DEFAULT 'phase4-migration';

CREATE INDEX control_tickets_consume_idx
  ON control_tickets(ticket_hash, expires_at)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

INSERT INTO feature_flags (key, enabled) VALUES
  ('workspace.screen', false),
  ('workspace.input', false),
  ('workspace.keyboard-rotation', false),
  ('workspace.clipboard', false),
  ('workspace.apps', false),
  ('workspace.shell', false),
  ('workspace.navigation', false)
ON CONFLICT (key) DO NOTHING;

COMMENT ON COLUMN control_tickets.authz_version IS
  'Authorization version bound when the one-time Phase 4 ticket is issued.';
COMMENT ON COLUMN control_tickets.correlation_id IS
  'Safe request correlation metadata; ticket values and control contents are never stored.';
