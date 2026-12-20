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

func (r *Repository) ReserveQuarantine(
	ctx context.Context,
	input domain.QuarantineInput,
) (domain.Quarantine, error) {
	if err := input.Validate(); err != nil {
		return domain.Quarantine{}, err
	}
	quarantinePath, err := domain.QuarantinePath(
		input.QuarantineRoot,
		input.InstanceID,
		input.OperationID,
	)
	if err != nil {
		return domain.Quarantine{}, err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.Quarantine{}, fmt.Errorf("begin quarantine reservation: %w", err)
	}
	defer tx.Rollback()

	existing, found, err := findQuarantineByOperation(ctx, tx, input.OperationID)
	if err != nil {
		return domain.Quarantine{}, err
	}
	if found {
		if existing.ID != input.ID ||
			existing.InstanceID != input.InstanceID ||
			existing.SourceDataPath != input.SourceDataPath ||
			existing.QuarantinePath != quarantinePath ||
			existing.ProjectID != input.ProjectID ||
			!existing.RetentionUntil.Equal(input.RetentionUntil.UTC()) {
			return domain.Quarantine{}, domain.ErrQuarantineConflict
		}
		existing.Reused = true
		return existing, nil
	}

	var operationType string
	var allocationPath string
	var allocationProject int
	err = tx.QueryRowContext(ctx, `
		SELECT
			operations.operation_type,
			allocations.data_path,
			allocations.project_id
		FROM operations
		JOIN allocations ON allocations.instance_id = operations.instance_id
		WHERE operations.id = ?
		  AND operations.instance_id = ?
		  AND allocations.project_released_at IS NULL
	`, input.OperationID, input.InstanceID).Scan(
		&operationType,
		&allocationPath,
		&allocationProject,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Quarantine{}, domain.ErrQuarantineConflict
	}
	if err != nil {
		return domain.Quarantine{}, fmt.Errorf("load quarantine allocation: %w", err)
	}
	if operationType != string(domain.OperationReset) &&
		operationType != string(domain.OperationRebuild) &&
		operationType != string(domain.OperationDelete) &&
		operationType != string(domain.OperationReclaim) {
		return domain.Quarantine{}, domain.ErrQuarantineState
	}
	if allocationPath != input.SourceDataPath ||
		allocationProject != input.ProjectID {
		return domain.Quarantine{}, domain.ErrQuarantineConflict
	}

	createdAt := input.CreatedAt.UTC()
	// A prior delete/reclaim attempt for this same instance can leave a
	// "reserved" quarantine that never moved any data: its owning operation
	// failed after reserving but before the filesystem move. The partial unique
	// index forbids a second non-cleaned reservation on the same project_id, so
	// every later attempt collides here and the instance stays wedged in error
	// forever, still holding its disk and inode quota. Such a reservation moved
	// nothing (moved_at IS NULL) and its operation is terminal, so it is inert:
	// a fresh attempt supersedes it, then reserves normally.
	if err := supersedeInertQuarantine(
		ctx,
		tx,
		input.InstanceID,
		input.SourceDataPath,
		input.ProjectID,
		input.OperationID,
		createdAt,
	); err != nil {
		return domain.Quarantine{}, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO quarantines(
			id, operation_id, instance_id, source_data_path,
			quarantine_path, project_id, status,
			retention_until, created_at
		) VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?)
	`,
		input.ID,
		input.OperationID,
		input.InstanceID,
		input.SourceDataPath,
		quarantinePath,
		input.ProjectID,
		input.RetentionUntil.UTC().Format(timeLayout),
		createdAt.Format(timeLayout),
	); err != nil {
		return domain.Quarantine{}, fmt.Errorf(
			"%w: insert quarantine: %v",
			domain.ErrQuarantineConflict,
			err,
		)
	}
	if err := insertQuarantineAudit(
		ctx,
		tx,
		"quarantine.reserved",
		input.ID,
		"reserved",
		map[string]any{
			"operationId": input.OperationID,
			"instanceId":  input.InstanceID,
			"projectId":   input.ProjectID,
		},
		createdAt,
	); err != nil {
		return domain.Quarantine{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Quarantine{}, fmt.Errorf("commit quarantine reservation: %w", err)
	}
	return domain.Quarantine{
		ID:             input.ID,
		OperationID:    input.OperationID,
		InstanceID:     input.InstanceID,
		SourceDataPath: input.SourceDataPath,
		QuarantinePath: quarantinePath,
		ProjectID:      input.ProjectID,
		Status:         domain.QuarantineReserved,
		RetentionUntil: input.RetentionUntil.UTC(),
		CreatedAt:      createdAt,
	}, nil
}

func (r *Repository) LoadQuarantineByOperation(
	ctx context.Context,
	operationID string,
) (domain.Quarantine, error) {
	result, found, err := findQuarantineByOperation(ctx, r.db, operationID)
	if err != nil {
		return domain.Quarantine{}, err
	}
	if !found {
		return domain.Quarantine{}, domain.ErrQuarantineNotFound
	}
	return result, nil
}

func (r *Repository) MarkQuarantineMoved(
	ctx context.Context,
	quarantineID string,
	now time.Time,
) error {
	return r.transitionQuarantine(
		ctx,
		quarantineID,
		domain.QuarantineReserved,
		domain.QuarantineMoved,
		"moved_at",
		"quarantine.moved",
		now,
	)
}

func (r *Repository) RotateProjectAllocation(
	ctx context.Context,
	quarantineID string,
	minimum int,
	maximum int,
	now time.Time,
) (int, error) {
	if minimum < 1 || minimum > maximum {
		return 0, errors.New("project ID pool is invalid")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin project rotation: %w", err)
	}
	defer tx.Rollback()
	var instanceID string
	var originalProject int
	var replacement sql.NullInt64
	var status string
	err = tx.QueryRowContext(ctx, `
		SELECT instance_id, project_id, replacement_project_id, status
		FROM quarantines
		WHERE id = ?
	`, quarantineID).Scan(
		&instanceID,
		&originalProject,
		&replacement,
		&status,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, domain.ErrQuarantineNotFound
	}
	if err != nil {
		return 0, fmt.Errorf("load project rotation: %w", err)
	}
	if replacement.Valid {
		return int(replacement.Int64), nil
	}
	if status != string(domain.QuarantineMoved) {
		return 0, domain.ErrQuarantineState
	}
	var currentProject int
	if err := tx.QueryRowContext(ctx, `
		SELECT project_id
		FROM allocations
		WHERE instance_id = ? AND project_released_at IS NULL
	`, instanceID).Scan(&currentProject); err != nil {
		return 0, fmt.Errorf("%w: load active project: %v", domain.ErrQuarantineConflict, err)
	}
	if currentProject != originalProject {
		return 0, domain.ErrQuarantineConflict
	}
	replacementID, err := nextAvailable(
		ctx,
		tx,
		"project_id",
		minimum,
		maximum,
	)
	if err != nil {
		return 0, err
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE allocations
		SET project_id = ?
		WHERE instance_id = ?
		  AND project_id = ?
		  AND project_released_at IS NULL
	`, replacementID, instanceID, originalProject)
	if err != nil {
		return 0, fmt.Errorf("rotate allocation project ID: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return 0, domain.ErrQuarantineConflict
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE quarantines
		SET replacement_project_id = ?
		WHERE id = ? AND replacement_project_id IS NULL
	`, replacementID, quarantineID); err != nil {
		return 0, fmt.Errorf("record replacement project ID: %w", err)
	}
	if err := insertQuarantineAudit(
		ctx,
		tx,
		"quarantine.project.rotated",
		quarantineID,
		"moved",
		map[string]any{
			"oldProjectId": originalProject,
			"newProjectId": replacementID,
		},
		now.UTC(),
	); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit project rotation: %w", err)
	}
	return replacementID, nil
}

func (r *Repository) ReleaseAllocationToQuarantine(
	ctx context.Context,
	quarantineID string,
	now time.Time,
) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin allocation release: %w", err)
	}
	defer tx.Rollback()
	var instanceID string
	var projectID int
	var replacement sql.NullInt64
	var status string
	var releasedAt sql.NullString
	err = tx.QueryRowContext(ctx, `
		SELECT
			quarantines.instance_id,
			quarantines.project_id,
			quarantines.replacement_project_id,
			quarantines.status,
			allocations.released_at
		FROM quarantines
		JOIN allocations ON allocations.instance_id = quarantines.instance_id
		WHERE quarantines.id = ?
	`, quarantineID).Scan(
		&instanceID,
		&projectID,
		&replacement,
		&status,
		&releasedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrQuarantineNotFound
	}
	if err != nil {
		return fmt.Errorf("load allocation release: %w", err)
	}
	if status != string(domain.QuarantineMoved) || replacement.Valid {
		return domain.ErrQuarantineState
	}
	if releasedAt.Valid {
		return nil
	}
	nowText := now.UTC().Format(timeLayout)
	result, err := tx.ExecContext(ctx, `
		UPDATE allocations
		SET adb_released_at = COALESCE(adb_released_at, ?),
		    project_released_at = COALESCE(project_released_at, ?),
		    released_at = COALESCE(released_at, ?)
		WHERE instance_id = ? AND project_id = ?
	`, nowText, nowText, nowText, instanceID, projectID)
	if err != nil {
		return fmt.Errorf("release allocation to quarantine: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil || affected != 1 {
		return domain.ErrQuarantineConflict
	}
	if err := insertQuarantineAudit(
		ctx,
		tx,
		"quarantine.allocation.released",
		quarantineID,
		"moved",
		map[string]any{"projectIdHeldByQuarantine": projectID},
		now.UTC(),
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit allocation release: %w", err)
	}
	return nil
}

func (r *Repository) transitionQuarantine(
	ctx context.Context,
	id string,
	from domain.QuarantineStatus,
	to domain.QuarantineStatus,
	timestampColumn string,
	action string,
	now time.Time,
) error {
	if timestampColumn != "moved_at" &&
		timestampColumn != "cleaning_started_at" &&
		timestampColumn != "cleaned_at" {
		return errors.New("unsupported quarantine timestamp")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin quarantine transition: %w", err)
	}
	defer tx.Rollback()
	var status string
	err = tx.QueryRowContext(
		ctx,
		"SELECT status FROM quarantines WHERE id = ?",
		id,
	).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrQuarantineNotFound
	}
	if err != nil {
		return fmt.Errorf("load quarantine transition: %w", err)
	}
	if status == string(to) {
		return nil
	}
	if status != string(from) {
		return domain.ErrQuarantineState
	}
	query := "UPDATE quarantines SET status = ?, " + timestampColumn + " = ? WHERE id = ? AND status = ?"
	result, err := tx.ExecContext(
		ctx,
		query,
		to,
		now.UTC().Format(timeLayout),
		id,
		from,
	)
	if err != nil {
		return fmt.Errorf("update quarantine transition: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ErrQuarantineState
	}
	if err := insertQuarantineAudit(
		ctx,
		tx,
		action,
		id,
		string(to),
		map[string]any{"from": from, "to": to},
		now.UTC(),
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit quarantine transition: %w", err)
	}
	return nil
}

// supersedeInertQuarantine drops an orphaned, never-moved "reserved" quarantine
// that blocks a fresh reservation on the same recycled project_id. It only
// removes a row that belongs to the same instance and source data, has moved no
// data, and whose owning operation has already reached a terminal state — so
// nothing on disk is lost and no in-flight reservation is stolen. When no such
// orphan exists it is a no-op and the caller's INSERT proceeds unchanged.
func supersedeInertQuarantine(
	ctx context.Context,
	tx *sql.Tx,
	instanceID string,
	sourceDataPath string,
	projectID int,
	newOperationID string,
	now time.Time,
) error {
	var orphanID, orphanOperationID string
	err := tx.QueryRowContext(ctx, `
		SELECT quarantines.id, quarantines.operation_id
		FROM quarantines
		JOIN operations ON operations.id = quarantines.operation_id
		WHERE quarantines.project_id = ?
		  AND quarantines.instance_id = ?
		  AND quarantines.source_data_path = ?
		  AND quarantines.status = 'reserved'
		  AND quarantines.moved_at IS NULL
		  AND quarantines.operation_id != ?
		  AND operations.status IN ('failed', 'succeeded', 'canceled')
	`, projectID, instanceID, sourceDataPath, newOperationID).Scan(
		&orphanID,
		&orphanOperationID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("find superseded quarantine: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM quarantines WHERE id = ?
	`, orphanID); err != nil {
		return fmt.Errorf("supersede quarantine reservation: %w", err)
	}
	return insertQuarantineAudit(
		ctx,
		tx,
		"quarantine.superseded",
		orphanID,
		"superseded",
		map[string]any{
			"instanceId":              instanceID,
			"projectId":               projectID,
			"orphanOperationId":       orphanOperationID,
			"supersededByOperationId": newOperationID,
		},
		now,
	)
}

func findQuarantineByOperation(
	ctx context.Context,
	queryer interface {
		QueryRowContext(context.Context, string, ...any) *sql.Row
	},
	operationID string,
) (domain.Quarantine, bool, error) {
	var result domain.Quarantine
	var status string
	var retention string
	var created string
	var replacement sql.NullInt64
	err := queryer.QueryRowContext(ctx, `
		SELECT
			id, operation_id, instance_id, source_data_path,
			quarantine_path, project_id, replacement_project_id,
			status, retention_until, created_at
		FROM quarantines WHERE operation_id = ?
	`, operationID).Scan(
		&result.ID,
		&result.OperationID,
		&result.InstanceID,
		&result.SourceDataPath,
		&result.QuarantinePath,
		&result.ProjectID,
		&replacement,
		&status,
		&retention,
		&created,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Quarantine{}, false, nil
	}
	if err != nil {
		return domain.Quarantine{}, false, fmt.Errorf("find quarantine reservation: %w", err)
	}
	result.Status = domain.QuarantineStatus(status)
	if replacement.Valid {
		result.ReplacementProjectID = int(replacement.Int64)
	}
	result.RetentionUntil, err = time.Parse(timeLayout, retention)
	if err != nil {
		return domain.Quarantine{}, false, fmt.Errorf("parse quarantine retention: %w", err)
	}
	result.CreatedAt, err = time.Parse(timeLayout, created)
	if err != nil {
		return domain.Quarantine{}, false, fmt.Errorf("parse quarantine creation: %w", err)
	}
	return result, true, nil
}

func insertQuarantineAudit(
	ctx context.Context,
	tx *sql.Tx,
	action string,
	id string,
	result string,
	event map[string]any,
	now time.Time,
) error {
	body, err := json.Marshal(auditEvent(ctx, event))
	if err != nil {
		return fmt.Errorf("encode quarantine audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller", "controller")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, ?, 'quarantine', ?, ?, ?, ?, ?)
	`,
		identity.Actor,
		action,
		id,
		result,
		string(body),
		now.UTC().Format(timeLayout),
		identity.Source,
	); err != nil {
		return fmt.Errorf("insert quarantine audit: %w", err)
	}
	return nil
}
