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

func (r *Repository) ScheduleOperation(
	ctx context.Context,
	input domain.OperationInput,
) (domain.OperationTicket, error) {
	if err := input.Validate(); err != nil {
		return domain.OperationTicket{}, err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.OperationTicket{}, fmt.Errorf("begin operation scheduling: %w", err)
	}
	defer tx.Rollback()
	if existing, found, err := existingOperationTicket(
		ctx,
		tx,
		input.IdempotencyKey,
		input.InstanceID,
		input.Type,
		input.RequestHash,
	); err != nil {
		return domain.OperationTicket{}, err
	} else if found {
		return existing, nil
	}
	var previousDesired string
	var observed string
	var publish bool
	err = tx.QueryRowContext(ctx, `
		SELECT desired_state, observed_state, publish
		FROM instances WHERE id = ?
	`, input.InstanceID).Scan(&previousDesired, &observed, &publish)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.OperationTicket{}, domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return domain.OperationTicket{}, fmt.Errorf("load operation instance: %w", err)
	}
	if err := validateOperationStartState(
		input.Type,
		domain.InstanceState(observed),
	); err != nil {
		return domain.OperationTicket{}, err
	}
	if operationNeedsRuntimeAdmission(
		input.Type,
		domain.InstanceState(observed),
	) {
		if err := admitRuntimeCapacity(
			ctx,
			tx,
			input.InstanceID,
			input.Capacity,
		); err != nil {
			return domain.OperationTicket{}, err
		}
	}
	var active int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM operations
		WHERE instance_id = ?
		  AND status IN ('queued', 'running', 'retry')
	`, input.InstanceID).Scan(&active); err != nil {
		return domain.OperationTicket{}, fmt.Errorf("check active operation: %w", err)
	}
	if active != 0 {
		return domain.OperationTicket{}, domain.ErrInstanceBusy
	}
	if _, err := domain.PlanOperationWithPublication(
		input.Type,
		input.ResetData,
		publish,
	); err != nil {
		return domain.OperationTicket{}, err
	}
	requestJSON, err := json.Marshal(operationOptions{
		ResetData:       input.ResetData,
		Publish:         publish,
		PreviousDesired: domain.DesiredState(previousDesired),
	})
	if err != nil {
		return domain.OperationTicket{}, fmt.Errorf("encode operation request: %w", err)
	}
	created := input.CreatedAt.UTC().Format(timeLayout)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO operations(
			id, instance_id, operation_type, status,
			idempotency_key, request_hash, request_json,
			current_step, created_at, updated_at
		) VALUES (?, ?, ?, 'queued', ?, ?, ?, 'scheduled', ?, ?)
	`,
		input.ID,
		input.InstanceID,
		input.Type,
		input.IdempotencyKey,
		input.RequestHash,
		string(requestJSON),
		created,
		created,
	); err != nil {
		return domain.OperationTicket{}, fmt.Errorf("insert lifecycle operation: %w", err)
	}
	desired := domain.DesiredRunning
	if input.Type == domain.OperationStop {
		desired = domain.DesiredStopped
	}
	if input.Type == domain.OperationDelete {
		desired = domain.DesiredDeleted
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE instances
		SET desired_state = ?, version = version + 1, updated_at = ?
		WHERE id = ?
	`, desired, created, input.InstanceID); err != nil {
		return domain.OperationTicket{}, fmt.Errorf("update desired state: %w", err)
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.operation.scheduled",
		input.InstanceID,
		"queued",
		map[string]any{
			"operationId": input.ID,
			"type":        input.Type,
			"resetData":   input.ResetData,
		},
		input.CreatedAt,
	); err != nil {
		return domain.OperationTicket{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.OperationTicket{}, fmt.Errorf("commit operation scheduling: %w", err)
	}
	return domain.OperationTicket{
		OperationID: input.ID,
		InstanceID:  input.InstanceID,
		Type:        input.Type,
		Status:      domain.OperationQueued,
	}, nil
}

// existingOperationTicket resolves an idempotency key to the operation it
// already created. A key reused for a different request is a conflict, not a
// second operation.
func existingOperationTicket(
	ctx context.Context,
	tx *sql.Tx,
	idempotencyKey string,
	instanceID string,
	operationType domain.OperationType,
	requestHash string,
) (domain.OperationTicket, bool, error) {
	var existing domain.OperationTicket
	var storedHash string
	err := tx.QueryRowContext(ctx, `
		SELECT id, instance_id, operation_type, status, request_hash
		FROM operations WHERE idempotency_key = ?
	`, idempotencyKey).Scan(
		&existing.OperationID,
		&existing.InstanceID,
		&existing.Type,
		&existing.Status,
		&storedHash,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.OperationTicket{}, false, nil
	}
	if err != nil {
		return domain.OperationTicket{}, false, fmt.Errorf(
			"load idempotent operation: %w",
			err,
		)
	}
	if existing.InstanceID != instanceID ||
		existing.Type != operationType ||
		storedHash != requestHash {
		return domain.OperationTicket{}, false, domain.ErrIdempotencyConflict
	}
	existing.Reused = true
	return existing, true, nil
}

// scheduleReconfigureOperation queues the work a persisted configuration change
// needs. It runs inside the reconfigure transaction, so the stored
// configuration and the operation that applies it commit together.
func scheduleReconfigureOperation(
	ctx context.Context,
	tx *sql.Tx,
	input domain.ReconfigureInput,
	plan domain.ReconfigurePlan,
	state instanceRuntimeState,
) (domain.OperationTicket, error) {
	if _, err := domain.PlanOperationWithOptions(
		domain.OperationReconfigure,
		domain.PlanOptions{Reconfigure: plan},
	); err != nil {
		return domain.OperationTicket{}, err
	}
	var active int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM operations
		WHERE instance_id = ?
		  AND status IN ('queued', 'running', 'retry')
	`, input.InstanceID).Scan(&active); err != nil {
		return domain.OperationTicket{}, fmt.Errorf(
			"check active operation: %w",
			err,
		)
	}
	if active != 0 {
		return domain.OperationTicket{}, domain.ErrInstanceBusy
	}
	requestJSON, err := json.Marshal(operationOptions{
		Publish:         plan.Publish,
		PreviousDesired: state.desired,
		Reconfigure:     &plan,
	})
	if err != nil {
		return domain.OperationTicket{}, fmt.Errorf(
			"encode reconfigure request: %w",
			err,
		)
	}
	created := input.RequestedAt.UTC().Format(timeLayout)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO operations(
			id, instance_id, operation_type, status,
			idempotency_key, request_hash, request_json,
			current_step, created_at, updated_at
		) VALUES (?, ?, 'reconfigure', 'queued', ?, ?, ?, 'scheduled', ?, ?)
	`,
		input.OperationID,
		input.InstanceID,
		input.IdempotencyKey,
		input.RequestHash,
		string(requestJSON),
		created,
		created,
	); err != nil {
		return domain.OperationTicket{}, fmt.Errorf(
			"insert reconfigure operation: %w",
			err,
		)
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.operation.scheduled",
		input.InstanceID,
		"queued",
		map[string]any{
			"operationId": input.OperationID,
			"type":        domain.OperationReconfigure,
			"plan":        plan,
		},
		input.RequestedAt,
	); err != nil {
		return domain.OperationTicket{}, err
	}
	return domain.OperationTicket{
		OperationID: input.OperationID,
		InstanceID:  input.InstanceID,
		Type:        domain.OperationReconfigure,
		Status:      domain.OperationQueued,
	}, nil
}

func operationNeedsRuntimeAdmission(
	operationType domain.OperationType,
	state domain.InstanceState,
) bool {
	if state != domain.StateStopped && state != domain.StateError {
		return false
	}
	return operationType == domain.OperationStart ||
		operationType == domain.OperationReset ||
		operationType == domain.OperationRebuild
}

func validateOperationStartState(
	operationType domain.OperationType,
	state domain.InstanceState,
) error {
	allowed := false
	switch operationType {
	case domain.OperationStart:
		allowed = state == domain.StateStopped || state == domain.StateError
	case domain.OperationStop:
		allowed = state == domain.StateAvailable ||
			state == domain.StateStopped ||
			state == domain.StateError
	case domain.OperationReset, domain.OperationRebuild,
		domain.OperationReconfigure:
		allowed = state == domain.StateAvailable ||
			state == domain.StateStopped ||
			state == domain.StateError
	case domain.OperationDelete:
		allowed = state != domain.StateDeleted
	}
	if !allowed {
		return domain.ErrInstanceState
	}
	return nil
}

func (r *Repository) GetInstance(
	ctx context.Context,
	instanceID string,
) (domain.InstanceView, error) {
	var view domain.InstanceView
	var updated string
	var leaseStatus sql.NullString
	var leaseExpiry sql.NullString
	var leaseMax sql.NullString
	var bootProfileJSON string
	var configuredAt sql.NullString
	var device scannedDeviceIdentity
	err := r.db.QueryRowContext(ctx, `
		SELECT
			instances.id,
			instances.display_name,
			instances.logical_serial,
			instances.desired_state,
			instances.observed_state,
			instances.health_state,
			instances.publication_state,
			instances.publish,
			COALESCE(instances.image_id, ''),
			COALESCE(images.android_release, ''),
			COALESCE(images.api_level, 0),
			COALESCE(instances.resource_profile_id, ''),
			COALESCE(instances.proxy_profile_id, ''),
			COALESCE(instances.device_profile_id, ''),
			COALESCE(instance_identities.serial, ''),
			COALESCE(instance_identities.wifi_mac, ''),
			COALESCE(instance_identities.bluetooth_mac, ''),
			COALESCE(instance_identities.android_id, ''),
			COALESCE(instance_identities.advertising_id, ''),
			COALESCE(
			  instances.cpu_millicores, resource_profiles.cpu_millicores, 0
			),
			COALESCE(
			  instances.memory_bytes, resource_profiles.memory_bytes, 0
			),
			COALESCE(
			  instances.memory_swap_bytes,
			  resource_profiles.memory_swap_bytes,
			  0
			),
			COALESCE(instances.pids_limit, resource_profiles.pids_limit, 0),
			COALESCE(instances.disk_bytes, resource_profiles.disk_bytes, 0),
			COALESCE(instances.inode_limit, resource_profiles.inode_limit, 0),
			COALESCE(
			  instances.boot_profile_json,
			  resource_profiles.boot_profile_json,
			  ''
			),
			CASE WHEN instances.cpu_millicores IS NOT NULL
			       OR instances.memory_bytes IS NOT NULL
			       OR instances.memory_swap_bytes IS NOT NULL
			       OR instances.pids_limit IS NOT NULL
			       OR instances.disk_bytes IS NOT NULL
			       OR instances.inode_limit IS NOT NULL
			       OR instances.boot_profile_json IS NOT NULL
			     THEN 1 ELSE 0 END,
			instances.configured_at,
			COALESCE(allocations.adb_port, 0),
			COALESCE(allocations.data_path, ''),
			COALESCE(allocations.project_id, 0),
			instance_leases.status,
			instance_leases.expires_at,
			instance_leases.max_expires_at,
			instances.updated_at
		FROM instances
		LEFT JOIN allocations ON allocations.instance_id = instances.id
		LEFT JOIN instance_leases ON instance_leases.instance_id = instances.id
		LEFT JOIN images ON images.id = instances.image_id
		LEFT JOIN resource_profiles
			ON resource_profiles.id = instances.resource_profile_id
		LEFT JOIN instance_identities
			ON instance_identities.instance_id = instances.id
		WHERE instances.id = ?
	`, instanceID).Scan(
		&view.ID,
		&view.DisplayName,
		&view.LogicalSerial,
		&view.DesiredState,
		&view.ObservedState,
		&view.HealthState,
		&view.PublicationState,
		&view.Publish,
		&view.ImageID,
		&view.AndroidRelease,
		&view.APILevel,
		&view.ResourceProfileID,
		&view.ProxyProfileID,
		&device.profileID,
		&device.serial,
		&device.wifiMAC,
		&device.bluetoothMAC,
		&device.androidID,
		&device.advertisingID,
		&view.CPUMillicores,
		&view.MemoryBytes,
		&view.MemorySwapBytes,
		&view.PidsLimit,
		&view.DiskBytes,
		&view.InodeLimit,
		&bootProfileJSON,
		&view.HardwareCustomized,
		&configuredAt,
		&view.ADBPort,
		&view.DataPath,
		&view.ProjectID,
		&leaseStatus,
		&leaseExpiry,
		&leaseMax,
		&updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.InstanceView{}, domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return domain.InstanceView{}, fmt.Errorf("get instance: %w", err)
	}
	device.applyTo(&view)
	if err := applyViewBootProfile(&view, bootProfileJSON); err != nil {
		return domain.InstanceView{}, err
	}
	if err := applyViewConfiguredAt(&view, configuredAt); err != nil {
		return domain.InstanceView{}, err
	}
	view.UpdatedAt, err = time.Parse(timeLayout, updated)
	if err != nil {
		return domain.InstanceView{}, fmt.Errorf("parse instance updated time: %w", err)
	}
	ensureDisplayName(&view)
	if leaseStatus.Valid {
		view.LeaseStatus = domain.LeaseStatus(leaseStatus.String)
	}
	if leaseExpiry.Valid {
		view.LeaseExpiresAt, err = time.Parse(timeLayout, leaseExpiry.String)
		if err != nil {
			return domain.InstanceView{}, fmt.Errorf("parse lease expiry: %w", err)
		}
	}
	if leaseMax.Valid {
		view.LeaseMaxAt, err = time.Parse(timeLayout, leaseMax.String)
		if err != nil {
			return domain.InstanceView{}, fmt.Errorf("parse lease maximum: %w", err)
		}
	}
	return view, nil
}

func (r *Repository) GetOperation(
	ctx context.Context,
	operationID string,
) (domain.OperationView, error) {
	var view domain.OperationView
	var lastCode sql.NullString
	var lastDetail sql.NullString
	var created string
	var updated string
	err := r.db.QueryRowContext(ctx, `
		SELECT
			id, instance_id, operation_type, status,
			current_step, step_index, attempt, max_attempts,
			last_error_code, last_error_detail, created_at, updated_at
		FROM operations WHERE id = ?
	`, operationID).Scan(
		&view.ID,
		&view.InstanceID,
		&view.Type,
		&view.Status,
		&view.CurrentStep,
		&view.StepIndex,
		&view.Attempt,
		&view.MaxAttempts,
		&lastCode,
		&lastDetail,
		&created,
		&updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.OperationView{}, domain.ErrNoOperation
	}
	if err != nil {
		return domain.OperationView{}, fmt.Errorf("get operation: %w", err)
	}
	view.LastErrorCode = lastCode.String
	view.LastErrorDetail = lastDetail.String
	view.CreatedAt, err = time.Parse(timeLayout, created)
	if err != nil {
		return domain.OperationView{}, fmt.Errorf("parse operation creation: %w", err)
	}
	view.UpdatedAt, err = time.Parse(timeLayout, updated)
	if err != nil {
		return domain.OperationView{}, fmt.Errorf("parse operation update: %w", err)
	}
	return view, nil
}
