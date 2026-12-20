package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) ListInstances(
	ctx context.Context,
) ([]domain.InstanceView, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT
			instances.id, instances.display_name, instances.logical_serial,
			instances.desired_state, instances.observed_state,
			instances.health_state, instances.publication_state,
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
			instance_leases.status, instance_leases.expires_at,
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
		ORDER BY instances.created_at, instances.id
	`)
	if err != nil {
		return nil, fmt.Errorf("list instances: %w", err)
	}
	defer rows.Close()
	var result []domain.InstanceView
	for rows.Next() {
		var view domain.InstanceView
		var leaseStatus sql.NullString
		var leaseExpiry sql.NullString
		var leaseMax sql.NullString
		var updated string
		var bootProfileJSON string
		var configuredAt sql.NullString
		var device scannedDeviceIdentity
		if err := rows.Scan(
			&view.ID, &view.DisplayName, &view.LogicalSerial,
			&view.DesiredState, &view.ObservedState,
			&view.HealthState, &view.PublicationState,
			&view.Publish,
			&view.ImageID, &view.AndroidRelease, &view.APILevel,
			&view.ResourceProfileID, &view.ProxyProfileID,
			&device.profileID, &device.serial, &device.wifiMAC,
			&device.bluetoothMAC, &device.androidID, &device.advertisingID,
			&view.CPUMillicores, &view.MemoryBytes, &view.MemorySwapBytes,
			&view.PidsLimit, &view.DiskBytes, &view.InodeLimit,
			&bootProfileJSON, &view.HardwareCustomized, &configuredAt,
			&view.ADBPort, &view.DataPath, &view.ProjectID,
			&leaseStatus, &leaseExpiry, &leaseMax, &updated,
		); err != nil {
			return nil, fmt.Errorf("scan instance list: %w", err)
		}
		device.applyTo(&view)
		if err := applyViewBootProfile(&view, bootProfileJSON); err != nil {
			return nil, err
		}
		if err := applyViewConfiguredAt(&view, configuredAt); err != nil {
			return nil, err
		}
		view.UpdatedAt, err = time.Parse(timeLayout, updated)
		if err != nil {
			return nil, fmt.Errorf("parse instance list update: %w", err)
		}
		ensureDisplayName(&view)
		if leaseStatus.Valid {
			view.LeaseStatus = domain.LeaseStatus(leaseStatus.String)
		}
		if leaseExpiry.Valid {
			view.LeaseExpiresAt, err = time.Parse(timeLayout, leaseExpiry.String)
			if err != nil {
				return nil, fmt.Errorf("parse instance list lease: %w", err)
			}
		}
		if leaseMax.Valid {
			view.LeaseMaxAt, err = time.Parse(timeLayout, leaseMax.String)
			if err != nil {
				return nil, fmt.Errorf("parse instance list lease maximum: %w", err)
			}
		}
		result = append(result, view)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate instance list: %w", err)
	}
	return result, nil
}

func (r *Repository) ListOperations(
	ctx context.Context,
	filter domain.OperationFilter,
) (domain.OperationPage, error) {
	if filter.Limit < 1 || filter.Limit > 1000 || filter.Offset < 0 {
		return domain.OperationPage{}, fmt.Errorf("operation page is invalid")
	}
	if filter.InstanceID != "" && !domain.ValidIdentifier(filter.InstanceID) {
		return domain.OperationPage{}, fmt.Errorf("operation instance filter is invalid")
	}
	switch filter.Status {
	case "", domain.OperationQueued, domain.OperationRunning,
		domain.OperationRetry, domain.OperationSucceeded,
		domain.OperationFailed, domain.OperationCanceled:
	default:
		return domain.OperationPage{}, fmt.Errorf("operation status filter is invalid")
	}
	switch filter.Type {
	case "", domain.OperationCreate, domain.OperationStart,
		domain.OperationStop, domain.OperationReset, domain.OperationRebuild,
		domain.OperationReconfigure, domain.OperationDelete,
		domain.OperationReclaim:
	default:
		return domain.OperationPage{}, fmt.Errorf("operation type filter is invalid")
	}

	where := []string{"1 = 1"}
	args := []any{}
	if filter.InstanceID != "" {
		where = append(where, "instance_id = ?")
		args = append(args, filter.InstanceID)
	}
	if filter.Status != "" {
		where = append(where, "status = ?")
		args = append(args, filter.Status)
	}
	if filter.Type != "" {
		where = append(where, "operation_type = ?")
		args = append(args, filter.Type)
	}
	clause := strings.Join(where, " AND ")
	var total int
	if err := r.db.QueryRowContext(
		ctx,
		"SELECT COUNT(*) FROM operations WHERE "+clause,
		args...,
	).Scan(&total); err != nil {
		return domain.OperationPage{}, fmt.Errorf("count operations: %w", err)
	}
	pageArgs := append(append([]any{}, args...), filter.Limit, filter.Offset)
	rows, err := r.db.QueryContext(ctx, `
		SELECT
			id, COALESCE(instance_id, ''), operation_type, status,
			COALESCE(current_step, ''), step_index, attempt, max_attempts,
			last_error_code, last_error_detail, created_at, updated_at
		FROM operations
		WHERE `+clause+`
		ORDER BY updated_at DESC, id DESC
		LIMIT ? OFFSET ?
	`, pageArgs...)
	if err != nil {
		return domain.OperationPage{}, fmt.Errorf("list operations: %w", err)
	}
	defer rows.Close()
	result := domain.OperationPage{
		Operations: []domain.OperationView{},
		Total:      total,
		Limit:      filter.Limit,
		Offset:     filter.Offset,
	}
	for rows.Next() {
		var view domain.OperationView
		var lastCode sql.NullString
		var lastDetail sql.NullString
		var created string
		var updated string
		if err := rows.Scan(
			&view.ID, &view.InstanceID, &view.Type, &view.Status,
			&view.CurrentStep, &view.StepIndex, &view.Attempt,
			&view.MaxAttempts, &lastCode, &lastDetail,
			&created, &updated,
		); err != nil {
			return domain.OperationPage{}, fmt.Errorf("scan operation list: %w", err)
		}
		view.LastErrorCode = lastCode.String
		view.LastErrorDetail = lastDetail.String
		view.CreatedAt, err = time.Parse(timeLayout, created)
		if err != nil {
			return domain.OperationPage{}, fmt.Errorf("parse operation creation: %w", err)
		}
		view.UpdatedAt, err = time.Parse(timeLayout, updated)
		if err != nil {
			return domain.OperationPage{}, fmt.Errorf("parse operation update: %w", err)
		}
		result.Operations = append(result.Operations, view)
	}
	if err := rows.Err(); err != nil {
		return domain.OperationPage{}, fmt.Errorf("iterate operations: %w", err)
	}
	return result, nil
}

func (r *Repository) ListQuarantines(
	ctx context.Context,
	status domain.QuarantineStatus,
	limit int,
) ([]domain.QuarantineView, error) {
	if limit < 1 || limit > 1000 {
		return nil, fmt.Errorf("quarantine list limit is invalid")
	}
	query := `
		SELECT
			id, operation_id, instance_id, quarantine_path, project_id,
			status, retention_until, cleanup_attempt, cleanup_max_attempts,
			COALESCE(last_error, '')
		FROM quarantines
	`
	args := []any{}
	if status != "" {
		query += " WHERE status = ?"
		args = append(args, status)
	}
	query += " ORDER BY created_at DESC, id LIMIT ?"
	args = append(args, limit)
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list quarantines: %w", err)
	}
	defer rows.Close()
	var result []domain.QuarantineView
	for rows.Next() {
		var view domain.QuarantineView
		var retention string
		if err := rows.Scan(
			&view.ID, &view.OperationID, &view.InstanceID,
			&view.QuarantinePath, &view.ProjectID, &view.Status,
			&retention, &view.CleanupAttempt, &view.CleanupMaxAttempts,
			&view.LastError,
		); err != nil {
			return nil, fmt.Errorf("scan quarantine list: %w", err)
		}
		view.RetentionUntil, err = time.Parse(timeLayout, retention)
		if err != nil {
			return nil, fmt.Errorf("parse quarantine retention: %w", err)
		}
		result = append(result, view)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate quarantine list: %w", err)
	}
	return result, nil
}

func (r *Repository) ListAuditEvents(
	ctx context.Context,
	limit int,
) ([]domain.AuditEventView, error) {
	if limit < 1 || limit > 1000 {
		return nil, fmt.Errorf("audit list limit is invalid")
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT
			id, actor, source, action, target_type, target_id,
			result, event_json, created_at
		FROM audit_events
		ORDER BY id DESC
		LIMIT ?
	`, limit)
	if err != nil {
		return nil, fmt.Errorf("list audit events: %w", err)
	}
	defer rows.Close()
	var result []domain.AuditEventView
	for rows.Next() {
		var view domain.AuditEventView
		var event string
		var created string
		if err := rows.Scan(
			&view.ID, &view.Actor, &view.Source, &view.Action,
			&view.TargetType, &view.TargetID,
			&view.Result, &event, &created,
		); err != nil {
			return nil, fmt.Errorf("scan audit event: %w", err)
		}
		if !json.Valid([]byte(event)) {
			return nil, fmt.Errorf("audit event %d contains invalid JSON", view.ID)
		}
		view.Event = json.RawMessage(event)
		view.CreatedAt, err = time.Parse(timeLayout, created)
		if err != nil {
			return nil, fmt.Errorf("parse audit event time: %w", err)
		}
		result = append(result, view)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate audit events: %w", err)
	}
	return result, nil
}
