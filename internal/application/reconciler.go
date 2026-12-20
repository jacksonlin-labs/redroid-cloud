package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/observation"
)

const reconcileInstanceLabel = "io.redroid-controller.instance-id"

type ReconcileCandidateRepository interface {
	ListReconcileCandidates(context.Context) ([]domain.ReconcileCandidate, error)
}

type ReconcileObservationReader interface {
	Latest() observation.Status
}

type RuntimeLifecycleScheduler interface {
	Schedule(context.Context, LifecycleRequest) (domain.OperationTicket, error)
}

type RuntimeReconciler struct {
	repository   ReconcileCandidateRepository
	observations ReconcileObservationReader
	lifecycle    RuntimeLifecycleScheduler
}

func NewRuntimeReconciler(
	repository ReconcileCandidateRepository,
	observations ReconcileObservationReader,
	lifecycle RuntimeLifecycleScheduler,
) (*RuntimeReconciler, error) {
	if repository == nil || observations == nil || lifecycle == nil {
		return nil, errors.New("runtime reconciler dependencies are required")
	}
	return &RuntimeReconciler{
		repository:   repository,
		observations: observations,
		lifecycle:    lifecycle,
	}, nil
}

func (reconciler *RuntimeReconciler) RunOnce(
	ctx context.Context,
) (bool, error) {
	status := reconciler.observations.Latest()
	if !status.Available || status.LastError != "" || status.Report.RunID == 0 {
		return false, nil
	}
	candidates, err := reconciler.repository.ListReconcileCandidates(ctx)
	if err != nil {
		return false, err
	}
	containerStates := make(map[string]string)
	conflicted := make(map[string]bool)
	for _, finding := range status.Report.Findings {
		if finding.InstanceID != "" &&
			(finding.Kind == "duplicate-managed-container" ||
				finding.Kind == "orphan-managed-container") {
			conflicted[finding.InstanceID] = true
		}
	}
	for _, container := range status.Report.Inventory.Containers {
		if container.Classification != "managed" {
			continue
		}
		instanceID := container.IdentityLabels[reconcileInstanceLabel]
		if instanceID == "" {
			continue
		}
		if _, exists := containerStates[instanceID]; exists {
			conflicted[instanceID] = true
			continue
		}
		containerStates[instanceID] = container.State
	}
	for _, candidate := range candidates {
		if !candidate.UpdatedAt.IsZero() &&
			!status.Report.ReconciledAt.IsZero() &&
			status.Report.ReconciledAt.Before(candidate.UpdatedAt) {
			continue
		}
		if conflicted[candidate.InstanceID] {
			continue
		}
		operationType, schedule := reconcileAction(
			candidate,
			containerStates[candidate.InstanceID],
		)
		if !schedule {
			continue
		}
		if coolingDown(candidate, operationType, status.Report.ReconciledAt) {
			continue
		}
		key := fmt.Sprintf(
			"reconcile-%s-%d-%s",
			candidate.InstanceID,
			status.Report.RunID,
			operationType,
		)
		_, err := reconciler.lifecycle.Schedule(
			ctx,
			LifecycleRequest{
				InstanceID:     candidate.InstanceID,
				IdempotencyKey: key,
				Type:           operationType,
			},
		)
		if errors.Is(err, domain.ErrInstanceBusy) ||
			errors.Is(err, domain.ErrInstanceState) {
			continue
		}
		if err != nil {
			return true, fmt.Errorf(
				"schedule reconcile for %s: %w",
				candidate.InstanceID,
				err,
			)
		}
		return true, nil
	}
	return false, nil
}

// reconcileRetryCooldown is how long the reconciler leaves an action alone
// after that same action failed for the instance.
//
// Without it a failure that no retry can fix - a data directory missing its
// owner marker, say - is rescheduled on every pass: on 2026-09-17 three
// instances produced a failed delete every 30 s for half an hour. A cooldown
// rather than a permanent stop, because an instance in error cannot be deleted
// from the console again, so once the cause is repaired the reconciler is the
// only thing that will finish the job.
const reconcileRetryCooldown = 15 * time.Minute

func coolingDown(
	candidate domain.ReconcileCandidate,
	action domain.OperationType,
	now time.Time,
) bool {
	last := candidate.LastOperation
	if last == nil || last.Type != action ||
		last.Status != domain.OperationFailed || now.IsZero() {
		return false
	}
	return now.Before(last.UpdatedAt.Add(reconcileRetryCooldown))
}

func reconcileAction(
	candidate domain.ReconcileCandidate,
	containerState string,
) (domain.OperationType, bool) {
	if candidate.DesiredState == domain.DesiredDeleted {
		return domain.OperationDelete, true
	}
	if candidate.DesiredState == domain.DesiredStopped {
		if containerState == "running" &&
			(candidate.ObservedState == domain.StateAvailable ||
				candidate.ObservedState == domain.StateError) {
			return domain.OperationStop, true
		}
		return "", false
	}
	if candidate.DesiredState != domain.DesiredRunning {
		return "", false
	}
	if candidate.ObservedState != domain.StateAvailable {
		return "", false
	}
	if containerState == "" || containerState != "running" {
		return domain.OperationRebuild, true
	}
	return "", false
}
