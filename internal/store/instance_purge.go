package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// PurgeInstance removes a deleted instance's record for good, together with
// its operation history.
//
// A deleted instance keeps its row so the console can show what happened to
// it, but the row also keeps its catalog image referenced: images.id is a
// foreign key target, so an image that ever backed an instance could never be
// removed. Purging is the explicit "I no longer need this history" step.
//
// It only applies to an instance that is fully gone - observed and desired
// state both deleted, no operation still in flight, and every quarantine of
// its data cleaned. Quarantine rows hold the project id until cleanup, and
// removing one early would let the id be reused over data still on disk.
//
// The audit log is not touched: it is the record of the purge itself.
func (r *Repository) PurgeInstance(
	ctx context.Context,
	instanceID string,
	now time.Time,
) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin instance purge: %w", err)
	}
	defer tx.Rollback()

	var observed, desired, displayName, imageID string
	err = tx.QueryRowContext(ctx, `
		SELECT observed_state, desired_state, display_name, COALESCE(image_id, '')
		FROM instances WHERE id = ?
	`, instanceID).Scan(&observed, &desired, &displayName, &imageID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return fmt.Errorf("load instance for purge: %w", err)
	}
	if observed != string(domain.StateDeleted) ||
		desired != string(domain.DesiredDeleted) {
		return domain.ErrInstanceState
	}

	var active int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM operations
		WHERE instance_id = ? AND status IN (?, ?, ?)
	`,
		instanceID,
		domain.OperationQueued, domain.OperationRunning, domain.OperationRetry,
	).Scan(&active); err != nil {
		return fmt.Errorf("count active operations: %w", err)
	}
	if active > 0 {
		return domain.ErrInstanceBusy
	}

	var pending int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM quarantines
		WHERE instance_id = ? AND status <> ?
	`, instanceID, domain.QuarantineCleaned).Scan(&pending); err != nil {
		return fmt.Errorf("count pending quarantines: %w", err)
	}
	if pending > 0 {
		return domain.ErrCleanupPending
	}

	var operations int
	if err := tx.QueryRowContext(
		ctx, "SELECT COUNT(*) FROM operations WHERE instance_id = ?", instanceID,
	).Scan(&operations); err != nil {
		return fmt.Errorf("count operations: %w", err)
	}
	// Children first: quarantines reference operations, and both reference
	// the instance. Allocations and leases cascade from the instance row.
	for _, statement := range []string{
		"DELETE FROM quarantines WHERE instance_id = ?",
		"DELETE FROM instance_identities WHERE instance_id = ?",
		"DELETE FROM operations WHERE instance_id = ?",
		"DELETE FROM instances WHERE id = ?",
	} {
		if _, err := tx.ExecContext(ctx, statement, instanceID); err != nil {
			return fmt.Errorf("purge instance: %w", err)
		}
	}

	event, err := json.Marshal(auditEvent(ctx, map[string]any{
		"displayName": displayName,
		"imageId":     imageID,
		"operations":  operations,
	}))
	if err != nil {
		return fmt.Errorf("encode purge audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller-api", "api")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, 'instance.purged', 'instance', ?, 'succeeded', ?, ?, ?)
	`,
		identity.Actor,
		instanceID,
		string(event),
		now.UTC().Format(timeLayout),
		identity.Source,
	); err != nil {
		return fmt.Errorf("record purge audit: %w", err)
	}
	return tx.Commit()
}
