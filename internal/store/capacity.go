package store

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type resourceTotals struct {
	cpu    int64
	memory int64
	pids   int64
	disk   int64
	inodes int64
}

type capacityCheck struct {
	name      string
	used      int64
	candidate int64
	requested int64
	limit     int64
}

func admitCapacity(
	ctx context.Context,
	tx *sql.Tx,
	profileID string,
	policy domain.CapacityPolicy,
) error {
	if !policy.Enabled {
		return nil
	}
	candidate, err := profileTotals(ctx, tx, profileID)
	if err != nil {
		return err
	}
	return admitTotals(ctx, tx, candidate, "", policy, true)
}

// admitRuntimeCapacity readmits the runtime share of one existing instance,
// using the hardware it effectively runs rather than its resource profile.
func admitRuntimeCapacity(
	ctx context.Context,
	tx *sql.Tx,
	instanceID string,
	policy domain.CapacityPolicy,
) error {
	if !policy.Enabled {
		return nil
	}
	candidate, err := effectiveInstanceTotals(ctx, tx, instanceID)
	if err != nil {
		return err
	}
	return admitTotals(ctx, tx, candidate, instanceID, policy, false)
}

// admitHardwareCapacity readmits one instance under a proposed hardware
// envelope. The instance is dropped from the used totals first, so a
// reconfigure is judged on the delta it introduces, not on its own footprint.
func admitHardwareCapacity(
	ctx context.Context,
	tx *sql.Tx,
	hardware domain.InstanceHardware,
	instanceID string,
	policy domain.CapacityPolicy,
) error {
	return admitTotals(
		ctx,
		tx,
		resourceTotals{
			cpu:    hardware.CPUMillicores,
			memory: hardware.MemoryBytes,
			pids:   hardware.PidsLimit,
			disk:   hardware.DiskBytes,
			inodes: hardware.InodeLimit,
		},
		instanceID,
		policy,
		true,
	)
}

func profileTotals(
	ctx context.Context,
	tx *sql.Tx,
	profileID string,
) (resourceTotals, error) {
	var candidate resourceTotals
	if err := tx.QueryRowContext(ctx, `
		SELECT
			cpu_millicores,
			memory_bytes,
			pids_limit,
			disk_bytes,
			inode_limit
		FROM resource_profiles
		WHERE id = ?
	`, profileID).Scan(
		&candidate.cpu,
		&candidate.memory,
		&candidate.pids,
		&candidate.disk,
		&candidate.inodes,
	); err != nil {
		return resourceTotals{}, fmt.Errorf("load candidate capacity: %w", err)
	}
	return candidate, nil
}

func effectiveInstanceTotals(
	ctx context.Context,
	tx *sql.Tx,
	instanceID string,
) (resourceTotals, error) {
	var candidate resourceTotals
	if err := tx.QueryRowContext(ctx, `
		SELECT
			COALESCE(instances.cpu_millicores, resource_profiles.cpu_millicores),
			COALESCE(instances.memory_bytes, resource_profiles.memory_bytes),
			COALESCE(instances.pids_limit, resource_profiles.pids_limit),
			COALESCE(instances.disk_bytes, resource_profiles.disk_bytes),
			COALESCE(instances.inode_limit, resource_profiles.inode_limit)
		FROM instances
		JOIN resource_profiles
		  ON resource_profiles.id = instances.resource_profile_id
		WHERE instances.id = ?
	`, instanceID).Scan(
		&candidate.cpu,
		&candidate.memory,
		&candidate.pids,
		&candidate.disk,
		&candidate.inodes,
	); err != nil {
		return resourceTotals{}, fmt.Errorf("load candidate capacity: %w", err)
	}
	return candidate, nil
}

func admitTotals(
	ctx context.Context,
	tx *sql.Tx,
	candidate resourceTotals,
	excludedInstanceID string,
	policy domain.CapacityPolicy,
	includePersistent bool,
) error {
	if !policy.Enabled {
		return nil
	}
	var used resourceTotals
	if err := tx.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(CASE
				WHEN instances.observed_state NOT IN ('stopped', 'deleted')
				THEN COALESCE(
				  instances.cpu_millicores,
				  resource_profiles.cpu_millicores
				) ELSE 0 END), 0),
			COALESCE(SUM(CASE
				WHEN instances.observed_state NOT IN ('stopped', 'deleted')
				THEN COALESCE(
				  instances.memory_bytes,
				  resource_profiles.memory_bytes
				) ELSE 0 END), 0),
			COALESCE(SUM(CASE
				WHEN instances.observed_state NOT IN ('stopped', 'deleted')
				THEN COALESCE(
				  instances.pids_limit,
				  resource_profiles.pids_limit
				) ELSE 0 END), 0),
			COALESCE(SUM(COALESCE(
			  instances.disk_bytes, resource_profiles.disk_bytes
			)), 0),
			COALESCE(SUM(COALESCE(
			  instances.inode_limit, resource_profiles.inode_limit
			)), 0)
		FROM allocations
		JOIN instances ON instances.id = allocations.instance_id
		JOIN resource_profiles
		  ON resource_profiles.id = instances.resource_profile_id
		WHERE allocations.project_released_at IS NULL
		  AND instances.id != ?
	`, excludedInstanceID).Scan(
		&used.cpu,
		&used.memory,
		&used.pids,
		&used.disk,
		&used.inodes,
	); err != nil {
		return fmt.Errorf("load active capacity: %w", err)
	}
	var quarantineDisk int64
	var quarantineInodes int64
	if err := tx.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(COALESCE(
			  instances.disk_bytes, resource_profiles.disk_bytes
			)), 0),
			COALESCE(SUM(COALESCE(
			  instances.inode_limit, resource_profiles.inode_limit
			)), 0)
		FROM quarantines
		JOIN instances ON instances.id = quarantines.instance_id
		JOIN resource_profiles
		  ON resource_profiles.id = instances.resource_profile_id
		WHERE quarantines.status != 'cleaned'
	`).Scan(&quarantineDisk, &quarantineInodes); err != nil {
		return fmt.Errorf("load quarantine capacity: %w", err)
	}
	checks := []capacityCheck{
		{
			name:      "cpu",
			used:      used.cpu,
			candidate: candidate.cpu,
			requested: used.cpu + candidate.cpu,
			limit:     policy.CPUMillicores - policy.ReserveCPUMillicores,
		},
		{
			name:      "memory",
			used:      used.memory,
			candidate: candidate.memory,
			requested: used.memory + candidate.memory,
			limit:     policy.MemoryBytes - policy.ReserveMemoryBytes,
		},
		{
			name:      "pids",
			used:      used.pids,
			candidate: candidate.pids,
			requested: used.pids + candidate.pids,
			limit:     policy.Pids - policy.ReservePids,
		},
	}
	if includePersistent {
		checks = append(checks,
			capacityCheck{
				name:      "disk",
				used:      used.disk + quarantineDisk,
				candidate: candidate.disk,
				requested: used.disk + quarantineDisk + candidate.disk,
				limit:     policy.DiskBytes - policy.ReserveDiskBytes,
			},
			capacityCheck{
				name:      "inodes",
				used:      used.inodes + quarantineInodes,
				candidate: candidate.inodes,
				requested: used.inodes + quarantineInodes + candidate.inodes,
				limit:     policy.Inodes - policy.ReserveInodes,
			},
		)
	}
	for _, check := range checks {
		if check.requested > check.limit {
			return &domain.CapacityExceededError{
				Resource:  check.name,
				Used:      check.used,
				Candidate: check.candidate,
				Usable:    check.limit,
			}
		}
	}
	return nil
}
