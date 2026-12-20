package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) ReserveCreate(
	ctx context.Context,
	input domain.ReservationInput,
) (domain.Reservation, error) {
	if err := input.Validate(); err != nil {
		return domain.Reservation{}, err
	}
	dataPath, err := domain.DataPath(input.Policy.DataRoot, input.InstanceID)
	if err != nil {
		return domain.Reservation{}, err
	}

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("begin create reservation: %w", err)
	}
	defer tx.Rollback()

	existing, found, err := findIdempotentReservation(
		ctx,
		tx,
		input.IdempotencyKey,
		input.RequestHash,
	)
	if err != nil {
		return domain.Reservation{}, err
	}
	if found {
		existing.Reused = true
		return existing, nil
	}
	if err := requireApprovedCatalog(ctx, tx, input.Spec); err != nil {
		return domain.Reservation{}, err
	}
	if err := admitCapacity(ctx, tx, input.Spec.ResourceProfileID, input.Policy.Capacity); err != nil {
		return domain.Reservation{}, err
	}
	adbPort, err := nextAvailable(
		ctx,
		tx,
		"adb_port",
		input.Policy.ADBPortMin,
		input.Policy.ADBPortMax,
	)
	if err != nil {
		return domain.Reservation{}, err
	}
	projectID, err := nextAvailable(
		ctx,
		tx,
		"project_id",
		input.Policy.ProjectIDMin,
		input.Policy.ProjectIDMax,
	)
	if err != nil {
		return domain.Reservation{}, err
	}
	containerIP, err := nextAvailableContainerIP(ctx, tx, input.Policy.Network)
	if err != nil {
		return domain.Reservation{}, err
	}

	createdAt := input.CreatedAt.Format(timeLayout)
	var deviceProfile domain.DeviceProfile
	if input.Spec.DeviceProfileID != "" {
		deviceProfile, err = loadDeviceProfileTx(
			ctx, tx, input.Spec.DeviceProfileID,
		)
		if err != nil {
			return domain.Reservation{}, err
		}
		if err := assertDeviceProfileMatchesImage(
			ctx, tx, deviceProfile, input.Spec.ImageID,
		); err != nil {
			return domain.Reservation{}, err
		}
	}
	displayName := strings.TrimSpace(input.Spec.DisplayName)
	if displayName == "" {
		displayName = domain.DefaultInstanceDisplayName(input.Spec.ImageID, input.InstanceID)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO instances(
			id, display_name, logical_serial, desired_state, observed_state,
			health_state, publication_state, image_id,
			resource_profile_id, proxy_profile_id, device_profile_id,
			publish, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?)
	`,
		input.InstanceID,
		displayName,
		input.LogicalSerial,
		domain.DesiredRunning,
		domain.StateRequested,
		domain.HealthUnknown,
		"unpublished",
		input.Spec.ImageID,
		input.Spec.ResourceProfileID,
		input.Spec.ProxyProfileID,
		input.Spec.DeviceProfileID,
		input.Spec.Publish,
		createdAt,
		createdAt,
	); err != nil {
		return domain.Reservation{}, allocationError("insert instance", err)
	}
	// The identity is derived in the same transaction that creates the
	// instance. An instance that exists without one would boot with reDroid's
	// serial while the console claimed it had a profile.
	if input.Spec.DeviceProfileID != "" {
		if err := insertDerivedIdentity(
			ctx, tx, input.InstanceID, deviceProfile, createdAt,
		); err != nil {
			return domain.Reservation{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO allocations(
			instance_id, adb_port, data_path, project_id, container_ip,
			reserved_at
		) VALUES (?, ?, ?, ?, ?, ?)
	`,
		input.InstanceID,
		adbPort,
		dataPath,
		projectID,
		containerIP,
		createdAt,
	); err != nil {
		return domain.Reservation{}, allocationError("insert allocation", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO operations(
			id, instance_id, operation_type, status, idempotency_key,
			request_hash, current_step, created_at, updated_at
			, request_json
		) VALUES (?, ?, 'create', 'queued', ?, ?, 'reserved', ?, ?, ?)
	`,
		input.OperationID,
		input.InstanceID,
		input.IdempotencyKey,
		input.RequestHash,
		createdAt,
		createdAt,
		fmt.Sprintf(`{"publish":%t}`, input.Spec.Publish),
	); err != nil {
		return domain.Reservation{}, allocationError("insert create operation", err)
	}
	if input.Lease != nil {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO instance_leases(
				instance_id, expires_at, max_expires_at,
				reclaim_policy, status, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'active', ?, ?)
		`,
			input.InstanceID,
			input.Lease.ExpiresAt.UTC().Format(timeLayout),
			input.Lease.MaxExpiresAt.UTC().Format(timeLayout),
			input.Lease.ReclaimPolicy,
			createdAt,
			createdAt,
		); err != nil {
			return domain.Reservation{}, allocationError(
				"insert reserved instance lease",
				err,
			)
		}
	}
	event, err := json.Marshal(auditEvent(ctx, map[string]any{
		"operationId":   input.OperationID,
		"logicalSerial": input.LogicalSerial,
		"adbPort":       adbPort,
		"projectId":     projectID,
	}))
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("encode reservation audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller", "controller")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id, result, event_json, created_at,
			source
		) VALUES (?, 'instance.create.reserve', 'instance', ?, 'queued', ?, ?, ?)
	`,
		identity.Actor,
		input.InstanceID,
		string(event),
		createdAt,
		identity.Source,
	); err != nil {
		return domain.Reservation{}, fmt.Errorf("insert reservation audit: %w", err)
	}
	if input.Lease != nil {
		if err := insertInstanceAudit(
			ctx,
			tx,
			"instance.lease.created",
			input.InstanceID,
			"active",
			map[string]any{
				"expiresAt":     input.Lease.ExpiresAt.UTC(),
				"maxExpiresAt":  input.Lease.MaxExpiresAt.UTC(),
				"reclaimPolicy": input.Lease.ReclaimPolicy,
			},
			input.CreatedAt,
		); err != nil {
			return domain.Reservation{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.Reservation{}, fmt.Errorf("commit create reservation: %w", err)
	}
	return domain.Reservation{
		InstanceID:    input.InstanceID,
		DisplayName:   displayName,
		OperationID:   input.OperationID,
		LogicalSerial: input.LogicalSerial,
		ADBPort:       adbPort,
		DataPath:      dataPath,
		ProjectID:     projectID,
		ContainerIP:   containerIP,
	}, nil
}

func findIdempotentReservation(
	ctx context.Context,
	tx *sql.Tx,
	key string,
	requestHash string,
) (domain.Reservation, bool, error) {
	var reservation domain.Reservation
	var storedHash string
	var operationType string
	err := tx.QueryRowContext(ctx, `
		SELECT instance_id, id, request_hash, operation_type
		FROM operations
		WHERE idempotency_key = ?
	`, key).Scan(
		&reservation.InstanceID,
		&reservation.OperationID,
		&storedHash,
		&operationType,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Reservation{}, false, nil
	}
	if err != nil {
		return domain.Reservation{}, false, fmt.Errorf("find idempotent reservation: %w", err)
	}
	if storedHash != requestHash || operationType != string(domain.OperationCreate) {
		return domain.Reservation{}, false, domain.ErrIdempotencyConflict
	}
	if err := tx.QueryRowContext(ctx, `
		SELECT
			instances.display_name,
			instances.logical_serial,
			allocations.adb_port,
			allocations.data_path,
			allocations.project_id,
			COALESCE(allocations.container_ip, '')
		FROM instances
		JOIN allocations ON allocations.instance_id = instances.id
		WHERE instances.id = ?
	`, reservation.InstanceID).Scan(
		&reservation.DisplayName,
		&reservation.LogicalSerial,
		&reservation.ADBPort,
		&reservation.DataPath,
		&reservation.ProjectID,
		&reservation.ContainerIP,
	); err != nil {
		return domain.Reservation{}, false, fmt.Errorf(
			"load idempotent reservation: %w",
			err,
		)
	}
	return reservation, true, nil
}

func requireApprovedCatalog(
	ctx context.Context,
	tx *sql.Tx,
	spec domain.CreateSpec,
) error {
	for table, id := range map[string]string{
		"images":            spec.ImageID,
		"resource_profiles": spec.ResourceProfileID,
	} {
		var count int
		query := "SELECT COUNT(*) FROM " + table + " WHERE id = ? AND status = 'approved'"
		if err := tx.QueryRowContext(ctx, query, id).Scan(&count); err != nil {
			return fmt.Errorf("query approved %s: %w", table, err)
		}
		if count != 1 {
			return fmt.Errorf("%w: %s %q", domain.ErrCatalogNotApproved, table, id)
		}
	}
	if spec.ProxyProfileID != "" {
		var count int
		if err := tx.QueryRowContext(
			ctx,
			"SELECT COUNT(*) FROM proxy_profiles WHERE id = ? AND enabled = 1",
			spec.ProxyProfileID,
		).Scan(&count); err != nil {
			return fmt.Errorf("query approved proxy profile: %w", err)
		}
		if count != 1 {
			return fmt.Errorf(
				"%w: proxy_profiles %q",
				domain.ErrCatalogNotApproved,
				spec.ProxyProfileID,
			)
		}
	}
	return nil
}

func nextAvailable(
	ctx context.Context,
	tx *sql.Tx,
	column string,
	minimum int,
	maximum int,
) (int, error) {
	if column != "adb_port" && column != "project_id" {
		return 0, errors.New("unsupported allocation column")
	}
	for candidate := minimum; candidate <= maximum; candidate++ {
		var count int
		var query string
		if column == "adb_port" {
			query = `
				SELECT COUNT(*)
				FROM allocations
				WHERE adb_released_at IS NULL AND adb_port = ?
			`
		} else {
			query = `
				SELECT
					(SELECT COUNT(*)
					 FROM allocations
					 WHERE project_released_at IS NULL AND project_id = ?)
					+
					(SELECT COUNT(*)
					 FROM quarantines
					 WHERE status != 'cleaned'
					   AND (project_id = ? OR replacement_project_id = ?))
			`
		}
		var err error
		if column == "adb_port" {
			err = tx.QueryRowContext(ctx, query, candidate).Scan(&count)
		} else {
			err = tx.QueryRowContext(
				ctx,
				query,
				candidate,
				candidate,
				candidate,
			).Scan(&count)
		}
		if err != nil {
			return 0, fmt.Errorf("query allocated %s: %w", column, err)
		}
		if count == 0 {
			return candidate, nil
		}
	}
	return 0, fmt.Errorf("%w: %s", domain.ErrCapacityExhausted, column)
}

func allocationError(action string, err error) error {
	return fmt.Errorf("%w: %s: %v", domain.ErrAllocationConflict, action, err)
}

// nextAvailableContainerIP walks the configured host range and returns the first
// address no live allocation holds.
//
// Unlike the ADB port, a released address is not immediately reusable: the proxy
// router routes by source IP, so handing a recycled address to a new instance
// before the old routing rule is gone would silently egress it through the wrong
// proxy. container_ip_released_at is only stamped once the router config no
// longer names the address, and until then the address stays taken.
func nextAvailableContainerIP(
	ctx context.Context,
	tx *sql.Tx,
	policy domain.InstanceNetworkPolicy,
) (string, error) {
	if err := policy.Validate(); err != nil {
		return "", err
	}
	for offset := policy.HostMin; offset <= policy.HostMax; offset++ {
		candidate, err := policy.ContainerIP(offset)
		if err != nil {
			return "", err
		}
		if candidate == policy.Gateway {
			continue
		}
		var count int
		if err := tx.QueryRowContext(ctx, `
			SELECT COUNT(*)
			FROM allocations
			WHERE container_ip_released_at IS NULL AND container_ip = ?
		`, candidate).Scan(&count); err != nil {
			return "", fmt.Errorf("query allocated container_ip: %w", err)
		}
		if count == 0 {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("%w: container_ip", domain.ErrCapacityExhausted)
}
