package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) ListReconcileCandidates(
	ctx context.Context,
) ([]domain.ReconcileCandidate, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT instances.id, instances.desired_state, instances.observed_state,
		       instances.updated_at,
		       last.operation_type, last.status,
		       COALESCE(last.last_error_code, ''), last.updated_at
		FROM instances
		LEFT JOIN operations AS last ON last.id = (
			SELECT id FROM operations
			WHERE operations.instance_id = instances.id
			ORDER BY created_at DESC, id DESC
			LIMIT 1
		)
		WHERE instances.observed_state != 'deleted'
		  AND NOT EXISTS (
			SELECT 1 FROM operations
			WHERE operations.instance_id = instances.id
			  AND operations.status IN ('queued', 'running', 'retry')
		  )
		ORDER BY instances.id
	`)
	if err != nil {
		return nil, fmt.Errorf("query reconcile candidates: %w", err)
	}
	defer rows.Close()
	var result []domain.ReconcileCandidate
	for rows.Next() {
		var candidate domain.ReconcileCandidate
		var updatedAt string
		var lastType, lastStatus, lastUpdated sql.NullString
		var lastCode string
		if err := rows.Scan(
			&candidate.InstanceID,
			&candidate.DesiredState,
			&candidate.ObservedState,
			&updatedAt,
			&lastType,
			&lastStatus,
			&lastCode,
			&lastUpdated,
		); err != nil {
			return nil, fmt.Errorf("scan reconcile candidate: %w", err)
		}
		candidate.UpdatedAt, err = time.Parse(timeLayout, updatedAt)
		if err != nil {
			return nil, fmt.Errorf("parse reconcile candidate timestamp: %w", err)
		}
		if lastType.Valid {
			last := &domain.ReconcileLastOperation{
				Type:      domain.OperationType(lastType.String),
				Status:    domain.OperationStatus(lastStatus.String),
				ErrorCode: lastCode,
			}
			last.UpdatedAt, err = time.Parse(timeLayout, lastUpdated.String)
			if err != nil {
				return nil, fmt.Errorf("parse last operation timestamp: %w", err)
			}
			candidate.LastOperation = last
		}
		result = append(result, candidate)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate reconcile candidates: %w", err)
	}
	return result, nil
}
