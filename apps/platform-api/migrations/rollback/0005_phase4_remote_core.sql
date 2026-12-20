DELETE FROM feature_flags WHERE key IN (
  'workspace.screen', 'workspace.input', 'workspace.keyboard-rotation',
  'workspace.clipboard', 'workspace.apps', 'workspace.shell', 'workspace.navigation'
);
DROP INDEX IF EXISTS control_tickets_consume_idx;
ALTER TABLE control_tickets DROP COLUMN IF EXISTS correlation_id;
ALTER TABLE control_tickets DROP COLUMN IF EXISTS authz_version;
