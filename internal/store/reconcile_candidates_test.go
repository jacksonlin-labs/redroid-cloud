package store

import (
	"context"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestListReconcileCandidatesExcludesActiveOperations(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("reconcile", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	candidates, err := repository.ListReconcileCandidates(context.Background())
	if err != nil {
		t.Fatalf("ListReconcileCandidates() error = %v", err)
	}
	if len(candidates) != 0 {
		t.Fatalf("active operation candidates = %#v", candidates)
	}
	if _, err := db.Exec(
		"UPDATE operations SET status = 'failed' WHERE id = ?",
		reservation.OperationID,
	); err != nil {
		t.Fatalf("finish operation: %v", err)
	}
	if _, err := db.Exec(
		"UPDATE instances SET observed_state = ?, desired_state = ? WHERE id = ?",
		domain.StateError,
		domain.DesiredRunning,
		reservation.InstanceID,
	); err != nil {
		t.Fatalf("set instance state: %v", err)
	}
	candidates, err = repository.ListReconcileCandidates(context.Background())
	if err != nil {
		t.Fatalf("ListReconcileCandidates() error = %v", err)
	}
	if len(candidates) != 1 ||
		candidates[0].InstanceID != reservation.InstanceID ||
		candidates[0].UpdatedAt.IsZero() {
		t.Fatalf("candidates = %#v", candidates)
	}
	// The latest operation travels with the candidate so the reconciler can
	// back off from an action that just failed.
	last := candidates[0].LastOperation
	if last == nil || last.Type != domain.OperationCreate ||
		last.Status != domain.OperationFailed || last.UpdatedAt.IsZero() {
		t.Fatalf("last operation = %#v", last)
	}
}
