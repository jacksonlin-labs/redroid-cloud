package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

// RecordAuditEvent stores an explicit control-plane action using the identity
// attached by the API authentication middleware.
func (r *Repository) RecordAuditEvent(
	ctx context.Context,
	action string,
	targetType string,
	targetID string,
	result string,
	event map[string]any,
	now time.Time,
) error {
	eventJSON, err := json.Marshal(auditEvent(ctx, event))
	if err != nil {
		return fmt.Errorf("encode audit event: %w", err)
	}
	identity := auditIdentity(ctx, "controller-api", "api")
	if _, err := r.db.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`,
		identity.Actor,
		action,
		targetType,
		targetID,
		result,
		string(eventJSON),
		now.UTC().Format(timeLayout),
		identity.Source,
	); err != nil {
		return fmt.Errorf("insert audit event: %w", err)
	}
	return nil
}
