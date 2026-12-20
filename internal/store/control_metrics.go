package store

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) ControlPlaneMetrics(
	ctx context.Context,
) (domain.ControlPlaneMetrics, error) {
	result := domain.ControlPlaneMetrics{
		InstancesByState:   map[domain.InstanceState]int{},
		OperationsByStatus: map[domain.OperationStatus]int{},
		LeasesByStatus:     map[domain.LeaseStatus]int{},
		QuarantinesByState: map[domain.QuarantineStatus]int{},
	}
	if err := scanCounts(
		ctx,
		r.db,
		"SELECT observed_state, COUNT(*) FROM instances GROUP BY observed_state",
		func(key string, count int) {
			result.InstancesByState[domain.InstanceState(key)] = count
		},
	); err != nil {
		return domain.ControlPlaneMetrics{}, err
	}
	if err := scanCounts(
		ctx,
		r.db,
		"SELECT status, COUNT(*) FROM operations GROUP BY status",
		func(key string, count int) {
			result.OperationsByStatus[domain.OperationStatus(key)] = count
		},
	); err != nil {
		return domain.ControlPlaneMetrics{}, err
	}
	if err := scanCounts(
		ctx,
		r.db,
		"SELECT status, COUNT(*) FROM instance_leases GROUP BY status",
		func(key string, count int) {
			result.LeasesByStatus[domain.LeaseStatus(key)] = count
		},
	); err != nil {
		return domain.ControlPlaneMetrics{}, err
	}
	if err := scanCounts(
		ctx,
		r.db,
		"SELECT status, COUNT(*) FROM quarantines GROUP BY status",
		func(key string, count int) {
			result.QuarantinesByState[domain.QuarantineStatus(key)] = count
		},
	); err != nil {
		return domain.ControlPlaneMetrics{}, err
	}
	if err := r.db.QueryRowContext(ctx, `
		SELECT
			COUNT(CASE WHEN adb_released_at IS NULL THEN 1 END),
			COUNT(CASE WHEN project_released_at IS NULL THEN 1 END)
		FROM allocations
	`).Scan(&result.ActiveADBPorts, &result.ActiveProjectIDs); err != nil {
		return domain.ControlPlaneMetrics{}, fmt.Errorf("query active allocations: %w", err)
	}
	return result, nil
}

func (r *Repository) CapacityUsage(
	ctx context.Context,
) (domain.CapacityUsage, error) {
	var result domain.CapacityUsage
	// Every column here is the instance's own value falling back to its
	// profile's, because that is what the instance actually holds: hardware can
	// be customised per instance, and the profile is only the template it was
	// created from. admitTotals reads it that way, and this query is what the
	// console shows before submitting - when the two disagree, every row of the
	// create form says 可创建 and the Controller then refuses the submission
	// with CAPACITY_EXHAUSTED, which is unactionable from the screen.
	if err := r.db.QueryRowContext(ctx, `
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
		FROM instances
		JOIN allocations ON allocations.instance_id = instances.id
		JOIN resource_profiles ON resource_profiles.id = instances.resource_profile_id
		WHERE allocations.project_released_at IS NULL
	`).Scan(
		&result.CPUMillicores,
		&result.MemoryBytes,
		&result.Pids,
		&result.DiskBytes,
		&result.Inodes,
	); err != nil {
		return domain.CapacityUsage{}, fmt.Errorf("query capacity usage: %w", err)
	}
	var quarantineDisk int64
	var quarantineInodes int64
	if err := r.db.QueryRowContext(ctx, `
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
		return domain.CapacityUsage{}, fmt.Errorf(
			"query quarantine capacity usage: %w",
			err,
		)
	}
	result.DiskBytes += quarantineDisk
	result.Inodes += quarantineInodes
	return result, nil
}

type countQuerier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func scanCounts(
	ctx context.Context,
	querier countQuerier,
	query string,
	accept func(string, int),
) error {
	rows, err := querier.QueryContext(ctx, query)
	if err != nil {
		return fmt.Errorf("query control-plane counts: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		var count int
		if err := rows.Scan(&key, &count); err != nil {
			return fmt.Errorf("scan control-plane counts: %w", err)
		}
		accept(key, count)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate control-plane counts: %w", err)
	}
	return nil
}
