ALTER TABLE audit_events ADD COLUMN source TEXT NOT NULL DEFAULT 'controller';

CREATE INDEX operations_admin_list_idx
    ON operations(updated_at DESC, status, operation_type, instance_id);
