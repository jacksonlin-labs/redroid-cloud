package store

import (
	"context"
	"fmt"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// ListAttachTargets returns the instances the attach reconciler keeps
// connected to the provider adb server: published to the data plane,
// published successfully, and currently available, with their live ADB port.
func (r *Repository) ListAttachTargets(
	ctx context.Context,
) ([]domain.AttachTarget, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT instances.id, allocations.adb_port
		FROM instances
		JOIN allocations ON allocations.instance_id = instances.id
		WHERE instances.publish = 1
		  AND instances.publication_state = 'published'
		  AND instances.observed_state = 'available'
		  AND allocations.adb_released_at IS NULL
		ORDER BY allocations.adb_port
	`)
	if err != nil {
		return nil, fmt.Errorf("query attach targets: %w", err)
	}
	defer rows.Close()
	var targets []domain.AttachTarget
	for rows.Next() {
		var target domain.AttachTarget
		if err := rows.Scan(&target.InstanceID, &target.ADBPort); err != nil {
			return nil, fmt.Errorf("scan attach target: %w", err)
		}
		targets = append(targets, target)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate attach targets: %w", err)
	}
	return targets, nil
}
