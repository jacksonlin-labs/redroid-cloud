package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) ApplyInstanceMarker(
	ctx context.Context,
	operation domain.ClaimedOperation,
	now time.Time,
) error {
	if operation.Step != domain.StepMarkAvailable &&
		operation.Step != domain.StepMarkDraining &&
		operation.Step != domain.StepMarkStopped &&
		operation.Step != domain.StepMarkDeleted {
		return domain.ErrInstanceState
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin instance marker: %w", err)
	}
	defer tx.Rollback()
	var current string
	var currentDesired string
	var publication string
	var publish bool
	err = tx.QueryRowContext(ctx, `
		SELECT observed_state, desired_state, publication_state, publish
		FROM instances WHERE id = ?
	`, operation.InstanceID).Scan(
		&current,
		&currentDesired,
		&publication,
		&publish,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return fmt.Errorf("load instance marker state: %w", err)
	}
	path, desired, health, err := markerTransition(
		operation.Type,
		operation.Step,
		domain.InstanceState(current),
		domain.DesiredState(currentDesired),
	)
	if err != nil {
		return err
	}
	target := path[len(path)-1]
	if operation.Step == domain.StepMarkAvailable {
		expected := domain.PublicationUnpublished
		if publish {
			expected = domain.PublicationPublished
		}
		if publication != string(expected) {
			return domain.ErrPublicationNotConverged
		}
	}
	if (operation.Step == domain.StepMarkStopped ||
		operation.Step == domain.StepMarkDeleted) &&
		publication != string(domain.PublicationUnpublished) {
		return domain.ErrPublicationNotConverged
	}
	if target == domain.InstanceState(current) {
		return nil
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE instances
		SET observed_state = ?,
		    desired_state = ?,
		    health_state = ?,
		    version = version + 1,
		    updated_at = ?
		WHERE id = ? AND observed_state = ?
	`,
		target,
		desired,
		health,
		now.UTC().Format(timeLayout),
		operation.InstanceID,
		current,
	)
	if err != nil {
		return fmt.Errorf("update instance marker: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ErrInstanceState
	}
	if operation.Step == domain.StepMarkStopped {
		if _, err := tx.ExecContext(ctx, `
			UPDATE instance_leases
			SET status = 'reclaimed', updated_at = ?
			WHERE instance_id = ? AND status = 'reclaiming'
		`, now.UTC().Format(timeLayout), operation.InstanceID); err != nil {
			return fmt.Errorf("complete reclaimed lease: %w", err)
		}
	}
	if operation.Step == domain.StepMarkDeleted {
		if _, err := tx.ExecContext(ctx, `
			UPDATE instance_leases
			SET status = 'reclaimed',
			    grace_until = NULL,
			    reaper_owner = NULL,
			    reaper_lease_until = NULL,
			    reaper_next_attempt_at = NULL,
			    last_error = NULL,
			    updated_at = ?
			WHERE instance_id = ?
			  AND status IN ('active', 'grace', 'reclaiming')
		`, now.UTC().Format(timeLayout), operation.InstanceID); err != nil {
			return fmt.Errorf("terminate deleted instance lease: %w", err)
		}
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.lifecycle.marked",
		operation.InstanceID,
		string(target),
		map[string]any{
			"operationId": operation.ID,
			"operation":   operation.Type,
			"step":        operation.Step,
			"from":        current,
			"path":        path,
		},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit instance marker: %w", err)
	}
	return nil
}

func markerTransition(
	operationType domain.OperationType,
	step domain.OperationStep,
	current domain.InstanceState,
	currentDesired domain.DesiredState,
) ([]domain.InstanceState, domain.DesiredState, domain.HealthState, error) {
	var desired domain.DesiredState
	var health = domain.HealthUnknown
	var target domain.InstanceState
	var allowed []domain.InstanceState
	switch step {
	case domain.StepMarkAvailable:
		desired = domain.DesiredRunning
		health = domain.HealthHealthy
		target = domain.StateAvailable
		switch operationType {
		case domain.OperationCreate:
			allowed = []domain.InstanceState{
				domain.StateRequested,
				domain.StateAllocated,
				domain.StateCreating,
				domain.StateStarting,
				domain.StateAndroidReady,
				domain.StateAvailable,
			}
		case domain.OperationStart:
			allowed = []domain.InstanceState{
				domain.StateError,
				domain.StateStopped,
				domain.StateStarting,
				domain.StateAndroidReady,
				domain.StateAvailable,
			}
		case domain.OperationReset:
			allowed = []domain.InstanceState{
				domain.StateResetting,
				domain.StateStarting,
				domain.StateAndroidReady,
				domain.StateAvailable,
			}
		case domain.OperationRebuild, domain.OperationReconfigure:
			allowed = []domain.InstanceState{
				domain.StateRebuilding,
				domain.StateStarting,
				domain.StateAndroidReady,
				domain.StateAvailable,
			}
		default:
			return nil, "", "", domain.ErrInstanceState
		}
	case domain.StepMarkDraining:
		health = domain.HealthUnknown
		switch operationType {
		case domain.OperationStop:
			desired = domain.DesiredStopped
			if current == domain.StateStopped {
				return []domain.InstanceState{domain.StateStopped},
					desired,
					health,
					nil
			}
			if current == domain.StateError {
				return []domain.InstanceState{
						domain.StateError,
						domain.StateStopping,
					},
					desired,
					health,
					nil
			}
			target = domain.StateDraining
			allowed = []domain.InstanceState{
				domain.StateAvailable,
				domain.StateDraining,
			}
		case domain.OperationReset, domain.OperationReclaim:
			desired = domain.DesiredRunning
			if operationType == domain.OperationReclaim {
				desired = domain.DesiredStopped
			}
			target = domain.StateResetting
			allowed = []domain.InstanceState{
				domain.StateAvailable,
				domain.StateDraining,
				domain.StateStopped,
				domain.StateError,
				domain.StateResetting,
			}
		case domain.OperationRebuild:
			desired = domain.DesiredRunning
			target = domain.StateRebuilding
			allowed = []domain.InstanceState{
				domain.StateAvailable,
				domain.StateDraining,
				domain.StateStopped,
				domain.StateError,
				domain.StateRebuilding,
			}
		case domain.OperationReconfigure:
			// A configuration change does not decide whether the instance
			// should run; it keeps whatever the operator asked for last.
			desired = currentDesired
			target = domain.StateRebuilding
			allowed = []domain.InstanceState{
				domain.StateAvailable,
				domain.StateDraining,
				domain.StateStopped,
				domain.StateError,
				domain.StateRebuilding,
			}
		case domain.OperationDelete:
			desired = domain.DesiredDeleted
			target = domain.StateDeleting
			allowed = []domain.InstanceState{
				domain.StateRequested,
				domain.StateAllocated,
				domain.StateCreating,
				domain.StateStarting,
				domain.StateAndroidReady,
				domain.StateAvailable,
				domain.StateDraining,
				domain.StateStopped,
				domain.StateError,
				domain.StateDeleting,
			}
		default:
			return nil, "", "", domain.ErrInstanceState
		}
	case domain.StepMarkStopped:
		desired = domain.DesiredStopped
		target = domain.StateStopped
		switch operationType {
		case domain.OperationStop:
			allowed = []domain.InstanceState{
				domain.StateDraining,
				domain.StateStopping,
				domain.StateStopped,
			}
		case domain.OperationReclaim:
			allowed = []domain.InstanceState{
				domain.StateResetting,
				domain.StateStopped,
			}
		case domain.OperationReconfigure:
			allowed = []domain.InstanceState{
				domain.StateRebuilding,
				domain.StateStopped,
			}
		default:
			return nil, "", "", domain.ErrInstanceState
		}
	case domain.StepMarkDeleted:
		if operationType != domain.OperationDelete {
			return nil, "", "", domain.ErrInstanceState
		}
		desired = domain.DesiredDeleted
		target = domain.StateDeleted
		allowed = []domain.InstanceState{domain.StateDeleting, domain.StateDeleted}
	default:
		return nil, "", "", domain.ErrInstanceState
	}
	path, ok := transitionPath(current, target, allowed)
	if !ok {
		return nil, "", "", domain.ErrInstanceState
	}
	return path, desired, health, nil
}

func transitionPath(
	current domain.InstanceState,
	target domain.InstanceState,
	allowed []domain.InstanceState,
) ([]domain.InstanceState, bool) {
	allowedSet := make(map[domain.InstanceState]bool, len(allowed))
	for _, state := range allowed {
		allowedSet[state] = true
	}
	if !allowedSet[current] || !allowedSet[target] {
		return nil, false
	}
	if current == target {
		return []domain.InstanceState{current}, true
	}
	queue := []domain.InstanceState{current}
	previous := map[domain.InstanceState]domain.InstanceState{}
	visited := map[domain.InstanceState]bool{current: true}
	for len(queue) > 0 {
		from := queue[0]
		queue = queue[1:]
		for _, to := range allowed {
			if visited[to] || domain.ValidateTransition(from, to) != nil {
				continue
			}
			visited[to] = true
			previous[to] = from
			if to == target {
				path := []domain.InstanceState{target}
				for path[len(path)-1] != current {
					path = append(path, previous[path[len(path)-1]])
				}
				for left, right := 0, len(path)-1; left < right; left, right = left+1, right-1 {
					path[left], path[right] = path[right], path[left]
				}
				return path, true
			}
			queue = append(queue, to)
		}
	}
	return nil, false
}
