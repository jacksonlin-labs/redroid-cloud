package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// LoadProxyRouterState projects the state the host proxy router routes on.
//
// An instance appears here for as long as it holds a live allocation, which is
// the same window in which a container may exist for it. Dropping it any earlier
// would let its address fall through to the router's fail-closed default while
// its container was still running; keeping it any longer would leave a live rule
// for an address that is about to be handed to somebody else.
func (r *Repository) LoadProxyRouterState(
	ctx context.Context,
) (domain.ProxyRouterState, error) {
	var state domain.ProxyRouterState

	profileRows, err := r.db.QueryContext(ctx, `
		SELECT id, mode, config_json, enabled
		FROM proxy_profiles
		WHERE status = 'approved'
		ORDER BY id
	`)
	if err != nil {
		return domain.ProxyRouterState{}, fmt.Errorf("load proxy profiles: %w", err)
	}
	defer profileRows.Close()
	for profileRows.Next() {
		var profile domain.ProxyProfile
		var configJSON string
		var enabled bool
		if err := profileRows.Scan(
			&profile.ID,
			&profile.Mode,
			&configJSON,
			&enabled,
		); err != nil {
			return domain.ProxyRouterState{}, fmt.Errorf("scan proxy profile: %w", err)
		}
		if err := decodeStrictJSON(
			configJSON,
			&profile.Config,
			"proxy profile config",
		); err != nil {
			return domain.ProxyRouterState{}, err
		}
		profile.Status = "disabled"
		if enabled {
			profile.Status = "enabled"
		}
		state.Profiles = append(state.Profiles, profile)
	}
	if err := profileRows.Err(); err != nil {
		return domain.ProxyRouterState{}, fmt.Errorf("iterate proxy profiles: %w", err)
	}

	assignmentRows, err := r.db.QueryContext(ctx, `
		SELECT
			instances.id,
			allocations.container_ip,
			COALESCE(instances.proxy_profile_id, '')
		FROM instances
		JOIN allocations
		  ON allocations.instance_id = instances.id
		 AND allocations.container_ip IS NOT NULL
		 AND allocations.released_at IS NULL
		ORDER BY allocations.container_ip
	`)
	if err != nil {
		return domain.ProxyRouterState{}, fmt.Errorf("load proxy assignments: %w", err)
	}
	defer assignmentRows.Close()
	for assignmentRows.Next() {
		var assignment domain.ProxyRouterAssignment
		if err := assignmentRows.Scan(
			&assignment.InstanceID,
			&assignment.ContainerIP,
			&assignment.ProxyProfileID,
		); err != nil {
			return domain.ProxyRouterState{}, fmt.Errorf("scan proxy assignment: %w", err)
		}
		state.Assignments = append(state.Assignments, assignment)
	}
	if err := assignmentRows.Err(); err != nil {
		return domain.ProxyRouterState{}, fmt.Errorf("iterate proxy assignments: %w", err)
	}
	return state, nil
}

// ReleaseRetiredContainerIPs frees the addresses of instances whose allocation
// is already fully released.
//
// This is deliberately separate from the other pools. Callers must have written
// and reloaded a router config that no longer names the address first, because
// Docker recycles addresses: handing one out again while its routing rule was
// still live would egress a new instance through the old instance's proxy.
func (r *Repository) ReleaseRetiredContainerIPs(
	ctx context.Context,
	now time.Time,
) (int, error) {
	result, err := r.db.ExecContext(ctx, `
		UPDATE allocations
		SET container_ip_released_at = ?
		WHERE released_at IS NOT NULL
		  AND container_ip IS NOT NULL
		  AND container_ip_released_at IS NULL
	`, now.UTC().Format(timeLayout))
	if err != nil {
		return 0, fmt.Errorf("release retired container IPs: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("count released container IPs: %w", err)
	}
	return int(affected), nil
}

// BackfillContainerIPs gives an address to any live instance created before
// egress moved to the host router.
//
// Those allocations have no container_ip at all, and nothing else would ever
// assign one: addresses are handed out at reservation time. Without this, an
// instance that predates the migration can never have its container rebuilt -
// the runtime refuses to create one it cannot route. Running it from the sync
// loop also repairs a row that lost its address some other way.
func (r *Repository) BackfillContainerIPs(
	ctx context.Context,
	policy domain.InstanceNetworkPolicy,
) (int, error) {
	if err := policy.Validate(); err != nil {
		return 0, err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin container IP backfill: %w", err)
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, `
		SELECT instance_id
		FROM allocations
		WHERE container_ip IS NULL AND released_at IS NULL
		ORDER BY reserved_at, instance_id
	`)
	if err != nil {
		return 0, fmt.Errorf("find allocations without a container IP: %w", err)
	}
	var pending []string
	for rows.Next() {
		var instanceID string
		if err := rows.Scan(&instanceID); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan allocation without a container IP: %w", err)
		}
		pending = append(pending, instanceID)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("iterate allocations without a container IP: %w", err)
	}
	rows.Close()
	if len(pending) == 0 {
		return 0, nil
	}

	for _, instanceID := range pending {
		address, err := nextAvailableContainerIP(ctx, tx, policy)
		if err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE allocations SET container_ip = ? WHERE instance_id = ?
		`, address, instanceID); err != nil {
			return 0, fmt.Errorf("backfill container IP: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit container IP backfill: %w", err)
	}
	return len(pending), nil
}
