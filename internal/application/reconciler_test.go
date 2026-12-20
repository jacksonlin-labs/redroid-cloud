package application

import (
	"context"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/inventory"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/observation"
)

type fakeReconcileCandidates struct {
	candidates []domain.ReconcileCandidate
}

func (repository fakeReconcileCandidates) ListReconcileCandidates(
	context.Context,
) ([]domain.ReconcileCandidate, error) {
	return repository.candidates, nil
}

type fakeReconcileObservations struct {
	status observation.Status
}

func (reader fakeReconcileObservations) Latest() observation.Status {
	return reader.status
}

type fakeRuntimeLifecycleScheduler struct {
	request LifecycleRequest
}

func (scheduler *fakeRuntimeLifecycleScheduler) Schedule(
	_ context.Context,
	request LifecycleRequest,
) (domain.OperationTicket, error) {
	scheduler.request = request
	return domain.OperationTicket{
		OperationID: "op-reconcile",
		InstanceID:  request.InstanceID,
		Type:        request.Type,
		Status:      domain.OperationQueued,
	}, nil
}

func TestRuntimeReconcilerRebuildsMissingAvailableInstance(t *testing.T) {
	scheduler := &fakeRuntimeLifecycleScheduler{}
	reconciler, err := NewRuntimeReconciler(
		fakeReconcileCandidates{candidates: []domain.ReconcileCandidate{{
			InstanceID:    "ins-one",
			DesiredState:  domain.DesiredRunning,
			ObservedState: domain.StateAvailable,
		}}},
		fakeReconcileObservations{status: observation.Status{
			Available: true,
			Report: observation.Report{
				RunID: 9,
				Inventory: inventory.Report{
					GeneratedAt: time.Now().UTC(),
				},
				Findings: []observation.Finding{{
					Kind:       "missing-managed-container",
					InstanceID: "ins-one",
				}},
			},
		}},
		scheduler,
	)
	if err != nil {
		t.Fatalf("NewRuntimeReconciler() error = %v", err)
	}
	worked, err := reconciler.RunOnce(context.Background())
	if err != nil || !worked {
		t.Fatalf("RunOnce() worked=%t error=%v", worked, err)
	}
	if scheduler.request.Type != domain.OperationRebuild ||
		scheduler.request.IdempotencyKey != "reconcile-ins-one-9-rebuild" {
		t.Fatalf("scheduled request = %#v", scheduler.request)
	}
}

func TestRuntimeReconcilerSkipsObservationOlderThanInstanceState(t *testing.T) {
	scheduler := &fakeRuntimeLifecycleScheduler{}
	instanceUpdatedAt := time.Date(2026, time.July, 25, 14, 1, 23, 0, time.UTC)
	reconciler, err := NewRuntimeReconciler(
		fakeReconcileCandidates{candidates: []domain.ReconcileCandidate{{
			InstanceID:    "ins-one",
			DesiredState:  domain.DesiredRunning,
			ObservedState: domain.StateAvailable,
			UpdatedAt:     instanceUpdatedAt,
		}}},
		fakeReconcileObservations{status: observation.Status{
			Available: true,
			Report: observation.Report{
				RunID:        9,
				ReconciledAt: instanceUpdatedAt.Add(-22 * time.Second),
			},
		}},
		scheduler,
	)
	if err != nil {
		t.Fatalf("NewRuntimeReconciler() error = %v", err)
	}
	worked, err := reconciler.RunOnce(context.Background())
	if err != nil || worked || scheduler.request.Type != "" {
		t.Fatalf(
			"RunOnce() worked=%t error=%v request=%#v",
			worked,
			err,
			scheduler.request,
		)
	}
}

func TestRuntimeReconcilerSkipsConflictedOwnership(t *testing.T) {
	scheduler := &fakeRuntimeLifecycleScheduler{}
	reconciler, err := NewRuntimeReconciler(
		fakeReconcileCandidates{candidates: []domain.ReconcileCandidate{{
			InstanceID:    "ins-one",
			DesiredState:  domain.DesiredRunning,
			ObservedState: domain.StateAvailable,
		}}},
		fakeReconcileObservations{status: observation.Status{
			Available: true,
			Report: observation.Report{
				RunID: 9,
				Findings: []observation.Finding{{
					Kind:       "duplicate-managed-container",
					InstanceID: "ins-one",
				}},
			},
		}},
		scheduler,
	)
	if err != nil {
		t.Fatalf("NewRuntimeReconciler() error = %v", err)
	}
	worked, err := reconciler.RunOnce(context.Background())
	if err != nil || worked || scheduler.request.Type != "" {
		t.Fatalf(
			"RunOnce() worked=%t error=%v request=%#v",
			worked,
			err,
			scheduler.request,
		)
	}
}

func deletedCandidate(last *domain.ReconcileLastOperation) domain.ReconcileCandidate {
	return domain.ReconcileCandidate{
		InstanceID:    "ins-gone",
		DesiredState:  domain.DesiredDeleted,
		ObservedState: domain.StateError,
		LastOperation: last,
	}
}

func runReconcileAt(
	t *testing.T,
	candidate domain.ReconcileCandidate,
	now time.Time,
) *fakeRuntimeLifecycleScheduler {
	t.Helper()
	scheduler := &fakeRuntimeLifecycleScheduler{}
	reconciler, err := NewRuntimeReconciler(
		fakeReconcileCandidates{candidates: []domain.ReconcileCandidate{candidate}},
		fakeReconcileObservations{status: observation.Status{
			Available: true,
			Report:    observation.Report{RunID: 3, ReconciledAt: now},
		}},
		scheduler,
	)
	if err != nil {
		t.Fatalf("NewRuntimeReconciler() error = %v", err)
	}
	if _, err := reconciler.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	return scheduler
}

// A delete that just failed is not rescheduled on every pass: a missing owner
// marker made three instances fail a delete every 30 s.
func TestRuntimeReconcilerBacksOffAfterTheSameActionFailed(t *testing.T) {
	now := time.Date(2026, 9, 17, 13, 30, 0, 0, time.UTC)
	failed := &domain.ReconcileLastOperation{
		Type:      domain.OperationDelete,
		Status:    domain.OperationFailed,
		ErrorCode: "VOLUME_OWNERSHIP",
		UpdatedAt: now.Add(-time.Minute),
	}
	if got := runReconcileAt(t, deletedCandidate(failed), now); got.request.Type != "" {
		t.Fatalf("scheduled during cooldown: %#v", got.request)
	}
	// Once the cooldown has passed it tries again - after a repair, the
	// reconciler is the only thing that will finish the delete.
	later := now.Add(reconcileRetryCooldown)
	if got := runReconcileAt(t, deletedCandidate(failed), later); got.request.Type != domain.OperationDelete {
		t.Fatalf("not rescheduled after cooldown: %#v", got.request)
	}
}

func TestRuntimeReconcilerIgnoresUnrelatedHistory(t *testing.T) {
	now := time.Date(2026, 9, 17, 13, 30, 0, 0, time.UTC)
	for _, last := range []*domain.ReconcileLastOperation{
		nil,
		{Type: domain.OperationDelete, Status: domain.OperationSucceeded, UpdatedAt: now},
		{Type: domain.OperationStop, Status: domain.OperationFailed, UpdatedAt: now},
	} {
		if got := runReconcileAt(t, deletedCandidate(last), now); got.request.Type != domain.OperationDelete {
			t.Fatalf("last=%#v: request = %#v", last, got.request)
		}
	}
}
