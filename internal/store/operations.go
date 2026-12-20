package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type operationOptions struct {
	ResetData       bool                    `json:"resetData"`
	Publish         bool                    `json:"publish"`
	PreviousDesired domain.DesiredState     `json:"previousDesired,omitempty"`
	Reconfigure     *domain.ReconfigurePlan `json:"reconfigure,omitempty"`
}

func (r *Repository) ClaimNextOperation(
	ctx context.Context,
	workerID string,
	now time.Time,
	leaseDuration time.Duration,
) (domain.ClaimedOperation, error) {
	if strings.TrimSpace(workerID) == "" {
		return domain.ClaimedOperation{}, errors.New("worker ID must not be empty")
	}
	if leaseDuration <= 0 {
		return domain.ClaimedOperation{}, errors.New("lease duration must be positive")
	}
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.ClaimedOperation{}, fmt.Errorf("begin operation claim: %w", err)
	}
	defer tx.Rollback()

	var operation domain.ClaimedOperation
	var operationType string
	var requestJSON string
	err = tx.QueryRowContext(ctx, `
		SELECT
			id, instance_id, operation_type, step_index, attempt,
			max_attempts, request_json
		FROM operations
		WHERE instance_id IS NOT NULL
		  AND cancel_requested = 0
		  AND (
		    (
		      status IN ('queued', 'retry')
		      AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
		    )
		    OR (
		      status = 'running'
		      AND lease_until IS NOT NULL
		      AND lease_until <= ?
		    )
		  )
		ORDER BY created_at, id
		LIMIT 1
	`, now.Format(timeLayout), now.Format(timeLayout)).Scan(
		&operation.ID,
		&operation.InstanceID,
		&operationType,
		&operation.StepIndex,
		&operation.Attempt,
		&operation.MaxAttempts,
		&requestJSON,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ClaimedOperation{}, domain.ErrNoOperation
	}
	if err != nil {
		return domain.ClaimedOperation{}, fmt.Errorf("select operation claim: %w", err)
	}
	operation.Type = domain.OperationType(operationType)
	plan, err := operationPlan(operation.Type, requestJSON)
	if err != nil {
		return domain.ClaimedOperation{}, err
	}
	if operation.StepIndex >= len(plan.Steps) {
		return domain.ClaimedOperation{}, fmt.Errorf(
			"operation %s step index %d exceeds plan length %d",
			operation.ID,
			operation.StepIndex,
			len(plan.Steps),
		)
	}
	operation.Step = plan.Steps[operation.StepIndex]
	operation.LeaseUntil = now.Add(leaseDuration)

	result, err := tx.ExecContext(ctx, `
		UPDATE operations
		SET status = 'running',
		    lease_owner = ?,
		    lease_until = ?,
		    current_step = ?,
		    claim_count = claim_count + 1,
		    updated_at = ?
		WHERE id = ?
		  AND cancel_requested = 0
		  AND (
		    status IN ('queued', 'retry')
		    OR (status = 'running' AND lease_until <= ?)
		  )
	`,
		workerID,
		operation.LeaseUntil.Format(timeLayout),
		operation.Step,
		now.Format(timeLayout),
		operation.ID,
		now.Format(timeLayout),
	)
	if err != nil {
		return domain.ClaimedOperation{}, fmt.Errorf("claim operation: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return domain.ClaimedOperation{}, fmt.Errorf("claim operation rows: %w", err)
	}
	if affected != 1 {
		return domain.ClaimedOperation{}, domain.ErrNoOperation
	}
	if err := tx.Commit(); err != nil {
		return domain.ClaimedOperation{}, fmt.Errorf("commit operation claim: %w", err)
	}
	return operation, nil
}

func (r *Repository) CompleteOperationStep(
	ctx context.Context,
	operationID string,
	workerID string,
	step domain.OperationStep,
	now time.Time,
) error {
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin step checkpoint: %w", err)
	}
	defer tx.Rollback()

	var operationType string
	var requestJSON string
	var currentStep string
	var stepIndex int
	var cancelRequested bool
	err = tx.QueryRowContext(ctx, `
		SELECT operation_type, request_json, current_step, step_index, cancel_requested
		FROM operations
		WHERE id = ?
		  AND status = 'running'
		  AND lease_owner = ?
		  AND lease_until > ?
	`, operationID, workerID, now.Format(timeLayout)).Scan(
		&operationType,
		&requestJSON,
		&currentStep,
		&stepIndex,
		&cancelRequested,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrLeaseLost
	}
	if err != nil {
		return fmt.Errorf("load step checkpoint: %w", err)
	}
	if currentStep != string(step) {
		return fmt.Errorf(
			"%w: database=%q worker=%q",
			domain.ErrStepMismatch,
			currentStep,
			step,
		)
	}
	plan, err := operationPlan(domain.OperationType(operationType), requestJSON)
	if err != nil {
		return err
	}
	if stepIndex >= len(plan.Steps) || plan.Steps[stepIndex] != step {
		return fmt.Errorf("%w: plan index %d", domain.ErrStepMismatch, stepIndex)
	}

	nextIndex := stepIndex + 1
	status := domain.OperationQueued
	nextStep := string(step)
	if cancelRequested {
		status = domain.OperationCanceled
		nextStep = "canceled"
	} else if nextIndex == len(plan.Steps) {
		status = domain.OperationSucceeded
		nextStep = "completed"
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE operations
		SET status = ?,
		    step_index = ?,
		    current_step = ?,
		    lease_owner = NULL,
		    lease_until = NULL,
		    next_attempt_at = NULL,
		    last_error_code = NULL,
		    last_error_detail = NULL,
		    updated_at = ?
		WHERE id = ? AND status = 'running' AND lease_owner = ?
	`,
		status,
		nextIndex,
		nextStep,
		now.Format(timeLayout),
		operationID,
		workerID,
	)
	if err != nil {
		return fmt.Errorf("checkpoint operation step: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("checkpoint operation rows: %w", err)
	}
	if affected != 1 {
		return domain.ErrLeaseLost
	}
	if err := insertOperationAudit(
		ctx,
		tx,
		"operation.step.completed",
		operationID,
		string(status),
		map[string]any{
			"step":      step,
			"stepIndex": stepIndex,
			"workerId":  workerID,
		},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit step checkpoint: %w", err)
	}
	return nil
}

func (r *Repository) FailOperationStep(
	ctx context.Context,
	operationID string,
	workerID string,
	failure domain.StepFailure,
	retryAt time.Time,
	now time.Time,
) error {
	if strings.TrimSpace(failure.Code) == "" {
		return errors.New("failure code must not be empty")
	}
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin operation failure: %w", err)
	}
	defer tx.Rollback()
	var attempts int
	var maxAttempts int
	var currentStep string
	var instanceID string
	err = tx.QueryRowContext(ctx, `
		SELECT attempt, max_attempts, instance_id
		FROM operations
		WHERE id = ?
		  AND status = 'running'
		  AND lease_owner = ?
		  AND lease_until > ?
	`, operationID, workerID, now.Format(timeLayout)).Scan(
		&attempts,
		&maxAttempts,
		&instanceID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrLeaseLost
	}
	if err != nil {
		return fmt.Errorf("load failed operation: %w", err)
	}
	attempts++
	status := domain.OperationFailed
	var nextAttempt any
	if failure.Retryable && attempts < maxAttempts {
		status = domain.OperationRetry
		nextAttempt = retryAt.UTC().Format(timeLayout)
	}
	detail := failure.Detail
	if len(detail) > 1024 {
		detail = detail[:1024]
	}
	if err := tx.QueryRowContext(
		ctx,
		"SELECT current_step FROM operations WHERE id = ?",
		operationID,
	).Scan(&currentStep); err != nil {
		return fmt.Errorf("load failed operation step: %w", err)
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE operations
		SET status = ?,
		    attempt = ?,
		    next_attempt_at = ?,
		    last_error_code = ?,
		    last_error_detail = ?,
		    lease_owner = NULL,
		    lease_until = NULL,
		    updated_at = ?
		WHERE id = ? AND status = 'running' AND lease_owner = ?
	`,
		status,
		attempts,
		nextAttempt,
		failure.Code,
		detail,
		now.Format(timeLayout),
		operationID,
		workerID,
	)
	if err != nil {
		return fmt.Errorf("record failed operation step: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("failed operation rows: %w", err)
	}
	if affected != 1 {
		return domain.ErrLeaseLost
	}
	if status == domain.OperationFailed && instanceID != "" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE instances
			SET observed_state = 'error',
			    health_state = 'error',
			    version = version + 1,
			    updated_at = ?
			WHERE id = ? AND observed_state != 'deleted'
		`, now.Format(timeLayout), instanceID); err != nil {
			return fmt.Errorf("mark terminally failed instance: %w", err)
		}
		if err := insertInstanceAudit(
			ctx,
			tx,
			"instance.operation.failed",
			instanceID,
			"error",
			map[string]any{
				"operationId": operationID,
				"step":        currentStep,
				"errorCode":   failure.Code,
			},
			now,
		); err != nil {
			return err
		}
	}
	if err := insertOperationAudit(
		ctx,
		tx,
		"operation.step.failed",
		operationID,
		string(status),
		map[string]any{
			"step":      currentStep,
			"attempt":   attempts,
			"errorCode": failure.Code,
			"retryAt":   nextAttempt,
			"workerId":  workerID,
		},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit operation failure: %w", err)
	}
	return nil
}

func (r *Repository) RenewOperationLease(
	ctx context.Context,
	operationID string,
	workerID string,
	leaseUntil time.Time,
	now time.Time,
) error {
	if !leaseUntil.After(now) {
		return errors.New("renewed lease must be in the future")
	}
	result, err := r.db.ExecContext(ctx, `
		UPDATE operations
		SET lease_until = ?, updated_at = ?
		WHERE id = ?
		  AND status = 'running'
		  AND lease_owner = ?
		  AND lease_until > ?
	`,
		leaseUntil.UTC().Format(timeLayout),
		now.UTC().Format(timeLayout),
		operationID,
		workerID,
		now.UTC().Format(timeLayout),
	)
	if err != nil {
		return fmt.Errorf("renew operation lease: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("renew operation lease rows: %w", err)
	}
	if affected != 1 {
		return domain.ErrLeaseLost
	}
	return nil
}

func (r *Repository) RequestOperationCancel(
	ctx context.Context,
	operationID string,
	now time.Time,
) error {
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin operation cancel: %w", err)
	}
	defer tx.Rollback()
	var instanceID string
	var operationType domain.OperationType
	var status string
	var currentStep string
	var stepIndex int
	var requestJSON string
	var observedState domain.InstanceState
	err = tx.QueryRowContext(ctx, `
		SELECT operations.instance_id, operations.operation_type,
		       operations.status, operations.current_step,
		       operations.step_index, operations.request_json,
		       instances.observed_state
		FROM operations
		JOIN instances ON instances.id = operations.instance_id
		WHERE operations.id = ?
	`, operationID).Scan(
		&instanceID,
		&operationType,
		&status,
		&currentStep,
		&stepIndex,
		&requestJSON,
		&observedState,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrOperationNotCancelable
	}
	if err != nil {
		return fmt.Errorf("load operation cancellation state: %w", err)
	}
	if status != string(domain.OperationQueued) ||
		stepIndex != 0 ||
		(currentStep != "scheduled" && currentStep != "reserved") {
		return domain.ErrOperationNotCancelable
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE operations
		SET cancel_requested = 1,
		    status = 'canceled',
		    current_step = 'canceled',
		    next_attempt_at = NULL,
		    updated_at = ?
		WHERE id = ? AND status = 'queued' AND step_index = 0
	`, now.Format(timeLayout), operationID)
	if err != nil {
		return fmt.Errorf("request operation cancel: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("cancel operation rows: %w", err)
	}
	if affected != 1 {
		return domain.ErrOperationNotCancelable
	}
	if operationType == domain.OperationCreate {
		if _, err := tx.ExecContext(ctx, `
			UPDATE instances
			SET desired_state = 'deleted', observed_state = 'deleted',
			    health_state = 'unknown', version = version + 1, updated_at = ?
			WHERE id = ? AND observed_state = 'requested'
		`, now.Format(timeLayout), instanceID); err != nil {
			return fmt.Errorf("cancel create instance: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE allocations
			SET adb_released_at = COALESCE(adb_released_at, ?),
			    project_released_at = COALESCE(project_released_at, ?),
			    released_at = COALESCE(released_at, ?)
			WHERE instance_id = ?
		`, now.Format(timeLayout), now.Format(timeLayout), now.Format(timeLayout), instanceID); err != nil {
			return fmt.Errorf("release canceled create allocation: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE instance_leases
			SET status = 'reclaimed', reaper_owner = NULL,
			    reaper_lease_until = NULL, updated_at = ?
			WHERE instance_id = ?
		`, now.Format(timeLayout), instanceID); err != nil {
			return fmt.Errorf("close canceled create lease: %w", err)
		}
	} else {
		var options operationOptions
		if requestJSON != "" {
			if err := json.Unmarshal([]byte(requestJSON), &options); err != nil {
				return fmt.Errorf("decode operation cancellation options: %w", err)
			}
		}
		previousDesired := options.PreviousDesired
		if previousDesired != domain.DesiredRunning &&
			previousDesired != domain.DesiredStopped &&
			previousDesired != domain.DesiredDeleted {
			previousDesired = domain.DesiredRunning
			if observedState == domain.StateStopped {
				previousDesired = domain.DesiredStopped
			}
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE instances
			SET desired_state = ?, version = version + 1, updated_at = ?
			WHERE id = ?
		`, previousDesired, now.Format(timeLayout), instanceID); err != nil {
			return fmt.Errorf("restore canceled operation desired state: %w", err)
		}
	}
	if err := insertOperationAudit(
		ctx,
		tx,
		"operation.cancel.requested",
		operationID,
		"accepted",
		map[string]any{"instanceId": instanceID, "type": operationType},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit operation cancel: %w", err)
	}
	return nil
}

func operationPlan(
	operationType domain.OperationType,
	requestJSON string,
) (domain.OperationPlan, error) {
	var options operationOptions
	if requestJSON != "" {
		if err := json.Unmarshal([]byte(requestJSON), &options); err != nil {
			return domain.OperationPlan{}, fmt.Errorf("decode operation options: %w", err)
		}
	}
	plan := domain.PlanOptions{
		ResetData: options.ResetData,
		Publish:   options.Publish,
	}
	if options.Reconfigure != nil {
		plan.Reconfigure = *options.Reconfigure
	}
	return domain.PlanOperationWithOptions(operationType, plan)
}

func insertOperationAudit(
	ctx context.Context,
	tx *sql.Tx,
	action string,
	operationID string,
	result string,
	event map[string]any,
	now time.Time,
) error {
	body, err := json.Marshal(auditEvent(ctx, event))
	if err != nil {
		return fmt.Errorf("encode operation audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller-worker", "worker")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id, result, event_json, created_at,
			source
		) VALUES (?, ?, 'operation', ?, ?, ?, ?, ?)
	`,
		identity.Actor,
		action,
		operationID,
		result,
		string(body),
		now.UTC().Format(timeLayout),
		identity.Source,
	); err != nil {
		return fmt.Errorf("insert operation audit: %w", err)
	}
	return nil
}
