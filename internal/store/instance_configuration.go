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

// ReconfigureInstance persists a configuration change and, in the same
// transaction, schedules the operation that carries it into the container. The
// two are inseparable: a stored configuration the runtime never picked up would
// leave the instance silently misreported.
func (r *Repository) ReconfigureInstance(
	ctx context.Context,
	input domain.ReconfigureInput,
) (domain.ReconfigureResult, error) {
	if !domain.ValidIdentifier(input.InstanceID) ||
		!domain.ValidIdentifier(input.IdempotencyKey) ||
		!domain.ValidIdentifier(input.RequestHash) ||
		!domain.ValidIdentifier(input.OperationID) ||
		input.RequestedAt.IsZero() {
		return domain.ReconfigureResult{}, errors.New("reconfigure input identity is invalid")
	}
	if input.Patch.Empty() {
		return domain.ReconfigureResult{}, domain.ErrConfigurationUnchanged
	}
	if err := input.Capacity.Validate(); err != nil {
		return domain.ReconfigureResult{}, err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.ReconfigureResult{}, fmt.Errorf("begin reconfigure: %w", err)
	}
	defer tx.Rollback()

	if ticket, found, err := existingOperationTicket(
		ctx,
		tx,
		input.IdempotencyKey,
		input.InstanceID,
		domain.OperationReconfigure,
		input.RequestHash,
	); err != nil {
		return domain.ReconfigureResult{}, err
	} else if found {
		configuration, _, _, err := loadInstanceConfiguration(ctx, tx, input.InstanceID)
		if err != nil {
			return domain.ReconfigureResult{}, err
		}
		return domain.ReconfigureResult{
			InstanceID:    input.InstanceID,
			Configuration: configuration,
			Operation:     &ticket,
		}, nil
	}

	current, profile, state, err := loadInstanceConfiguration(
		ctx,
		tx,
		input.InstanceID,
	)
	if err != nil {
		return domain.ReconfigureResult{}, err
	}
	if state.observed == domain.StateDeleted ||
		state.desired == domain.DesiredDeleted {
		return domain.ReconfigureResult{}, domain.ErrInstanceState
	}
	if state.observed != domain.StateAvailable &&
		state.observed != domain.StateStopped &&
		state.observed != domain.StateError {
		return domain.ReconfigureResult{}, domain.ErrInstanceState
	}
	requested, change, err := input.Patch.Merge(current, profile)
	if err != nil {
		return domain.ReconfigureResult{}, err
	}
	if requested.ProxyProfileID != "" {
		if err := requireEnabledProxyProfile(
			ctx,
			tx,
			requested.ProxyProfileID,
		); err != nil {
			return domain.ReconfigureResult{}, err
		}
	}
	if err := admitHardwareCapacity(
		ctx,
		tx,
		requested.Hardware,
		input.InstanceID,
		input.Capacity,
	); err != nil {
		return domain.ReconfigureResult{}, err
	}
	if err := writeInstanceConfiguration(
		ctx,
		tx,
		input.InstanceID,
		requested,
		input.RequestedAt,
	); err != nil {
		return domain.ReconfigureResult{}, err
	}

	plan := reconfigurePlan(change, requested.Publish, state)
	result := domain.ReconfigureResult{
		InstanceID:    input.InstanceID,
		Configuration: requested,
		Change:        change,
	}
	if !plan.Empty() {
		ticket, err := scheduleReconfigureOperation(ctx, tx, input, plan, state)
		if err != nil {
			return domain.ReconfigureResult{}, err
		}
		result.Operation = &ticket
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.reconfigured",
		input.InstanceID,
		"accepted",
		map[string]any{
			"operationId": operationIDOrEmpty(result.Operation),
			"change":      change,
			"before":      current,
			"after":       requested,
		},
		input.RequestedAt,
	); err != nil {
		return domain.ReconfigureResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.ReconfigureResult{}, fmt.Errorf("commit reconfigure: %w", err)
	}
	return result, nil
}

type instanceRuntimeState struct {
	observed    domain.InstanceState
	desired     domain.DesiredState
	publication domain.PublicationState
}

// reconfigurePlan turns the classified change plus the instance state into the
// concrete work the operation has to run.
func reconfigurePlan(
	change domain.ConfigurationChange,
	publish bool,
	state instanceRuntimeState,
) domain.ReconfigurePlan {
	published := state.publication == domain.PublicationPublished ||
		state.publication == domain.PublicationPublishing
	running := state.observed != domain.StateStopped
	plan := domain.ReconfigurePlan{
		RecreateContainer: change.RecreateRequired(),
		ApplyQuota:        change.Quota,
		Restart:           running,
	}
	if plan.RecreateContainer {
		plan.Unpublish = published
		plan.Publish = publish && running
		return plan
	}
	// Without a container recreate the only remaining runtime work is moving
	// the device onto or off the provider adb server, and only a running instance is published.
	if change.Publication && running {
		plan.Unpublish = published && !publish
		plan.Publish = !published && publish
	}
	return plan
}

func loadInstanceConfiguration(
	ctx context.Context,
	tx *sql.Tx,
	instanceID string,
) (
	domain.InstanceConfiguration,
	domain.InstanceHardware,
	instanceRuntimeState,
	error,
) {
	var current domain.InstanceConfiguration
	var profile domain.InstanceHardware
	var state instanceRuntimeState
	var currentBoot string
	var profileBoot string
	err := tx.QueryRowContext(ctx, `
		SELECT
			COALESCE(instances.cpu_millicores, resource_profiles.cpu_millicores),
			COALESCE(instances.memory_bytes, resource_profiles.memory_bytes),
			COALESCE(
			  instances.memory_swap_bytes,
			  resource_profiles.memory_swap_bytes
			),
			COALESCE(instances.pids_limit, resource_profiles.pids_limit),
			COALESCE(instances.disk_bytes, resource_profiles.disk_bytes),
			COALESCE(instances.inode_limit, resource_profiles.inode_limit),
			COALESCE(
			  instances.boot_profile_json,
			  resource_profiles.boot_profile_json
			),
			resource_profiles.cpu_millicores,
			resource_profiles.memory_bytes,
			resource_profiles.memory_swap_bytes,
			resource_profiles.pids_limit,
			resource_profiles.disk_bytes,
			resource_profiles.inode_limit,
			resource_profiles.boot_profile_json,
			COALESCE(instances.proxy_profile_id, ''),
			instances.publish,
			instances.observed_state,
			instances.desired_state,
			instances.publication_state
		FROM instances
		JOIN resource_profiles
		  ON resource_profiles.id = instances.resource_profile_id
		WHERE instances.id = ?
	`, instanceID).Scan(
		&current.Hardware.CPUMillicores,
		&current.Hardware.MemoryBytes,
		&current.Hardware.MemorySwapBytes,
		&current.Hardware.PidsLimit,
		&current.Hardware.DiskBytes,
		&current.Hardware.InodeLimit,
		&currentBoot,
		&profile.CPUMillicores,
		&profile.MemoryBytes,
		&profile.MemorySwapBytes,
		&profile.PidsLimit,
		&profile.DiskBytes,
		&profile.InodeLimit,
		&profileBoot,
		&current.ProxyProfileID,
		&current.Publish,
		&state.observed,
		&state.desired,
		&state.publication,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.InstanceConfiguration{},
			domain.InstanceHardware{},
			instanceRuntimeState{},
			domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return domain.InstanceConfiguration{},
			domain.InstanceHardware{},
			instanceRuntimeState{},
			fmt.Errorf("load instance configuration: %w", err)
	}
	if err := decodeBootProfile(currentBoot, &current.Hardware.Boot); err != nil {
		return domain.InstanceConfiguration{},
			domain.InstanceHardware{},
			instanceRuntimeState{},
			err
	}
	if err := decodeBootProfile(profileBoot, &profile.Boot); err != nil {
		return domain.InstanceConfiguration{},
			domain.InstanceHardware{},
			instanceRuntimeState{},
			err
	}
	return current, profile, state, nil
}

func writeInstanceConfiguration(
	ctx context.Context,
	tx *sql.Tx,
	instanceID string,
	configuration domain.InstanceConfiguration,
	now time.Time,
) error {
	boot, err := json.Marshal(configuration.Hardware.Boot)
	if err != nil {
		return fmt.Errorf("encode instance boot profile: %w", err)
	}
	var proxyProfileID any
	if configuration.ProxyProfileID != "" {
		proxyProfileID = configuration.ProxyProfileID
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE instances
		SET cpu_millicores = ?,
		    memory_bytes = ?,
		    memory_swap_bytes = ?,
		    pids_limit = ?,
		    disk_bytes = ?,
		    inode_limit = ?,
		    boot_profile_json = ?,
		    proxy_profile_id = ?,
		    publish = ?,
		    configured_at = ?,
		    version = version + 1,
		    updated_at = ?
		WHERE id = ?
	`,
		configuration.Hardware.CPUMillicores,
		configuration.Hardware.MemoryBytes,
		configuration.Hardware.MemorySwapBytes,
		configuration.Hardware.PidsLimit,
		configuration.Hardware.DiskBytes,
		configuration.Hardware.InodeLimit,
		string(boot),
		proxyProfileID,
		configuration.Publish,
		now.UTC().Format(timeLayout),
		now.UTC().Format(timeLayout),
		instanceID,
	)
	if err != nil {
		return fmt.Errorf("write instance configuration: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ErrExecutionSpecNotFound
	}
	return nil
}

func requireEnabledProxyProfile(
	ctx context.Context,
	tx *sql.Tx,
	proxyProfileID string,
) error {
	var enabled bool
	err := tx.QueryRowContext(ctx, `
		SELECT enabled FROM proxy_profiles WHERE id = ?
	`, proxyProfileID).Scan(&enabled)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrCatalogNotFound
	}
	if err != nil {
		return fmt.Errorf("load proxy profile: %w", err)
	}
	if !enabled {
		return domain.ErrCatalogNotApproved
	}
	return nil
}

func operationIDOrEmpty(ticket *domain.OperationTicket) string {
	if ticket == nil {
		return ""
	}
	return ticket.OperationID
}

func applyViewBootProfile(view *domain.InstanceView, body string) error {
	if body == "" {
		return nil
	}
	if err := decodeBootProfile(body, &view.BootProfile); err != nil {
		return err
	}
	return nil
}

func applyViewConfiguredAt(view *domain.InstanceView, value sql.NullString) error {
	if !value.Valid || value.String == "" {
		return nil
	}
	parsed, err := time.Parse(timeLayout, value.String)
	if err != nil {
		return fmt.Errorf("parse instance configuration time: %w", err)
	}
	view.ConfiguredAt = &parsed
	return nil
}
