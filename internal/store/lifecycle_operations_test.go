package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestScheduleOperationIsIdempotentAndUsesPublicationPlan(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "schedule", true)
	if _, err := db.Exec(
		"UPDATE operations SET status = 'succeeded' WHERE id = ?",
		reservation.OperationID,
	); err != nil {
		t.Fatalf("complete create operation: %v", err)
	}
	if _, err := db.Exec(
		"UPDATE instances SET observed_state = 'available' WHERE id = ?",
		reservation.InstanceID,
	); err != nil {
		t.Fatalf("seed schedulable instance: %v", err)
	}
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	input := domain.OperationInput{
		ID:             "op-scheduled-stop",
		InstanceID:     reservation.InstanceID,
		IdempotencyKey: "stop-request-one",
		RequestHash:    "abcdef",
		Type:           domain.OperationStop,
		CreatedAt:      now,
	}
	first, err := repository.ScheduleOperation(context.Background(), input)
	if err != nil {
		t.Fatalf("ScheduleOperation() error = %v", err)
	}
	replay := input
	replay.ID = "op-unused"
	second, err := repository.ScheduleOperation(context.Background(), replay)
	if err != nil {
		t.Fatalf("replayed ScheduleOperation() error = %v", err)
	}
	if first.OperationID != second.OperationID || !second.Reused {
		t.Fatalf("first=%#v second=%#v", first, second)
	}
	view, err := repository.GetOperation(context.Background(), first.OperationID)
	if err != nil || view.Status != domain.OperationQueued {
		t.Fatalf("GetOperation() = %#v, %v", view, err)
	}
	claim, err := repository.ClaimNextOperation(
		context.Background(),
		"worker-one",
		now.Add(time.Second),
		time.Minute,
	)
	if err != nil ||
		claim.Step != domain.StepMarkDraining ||
		claim.Type != domain.OperationStop {
		t.Fatalf("claim = %#v, %v", claim, err)
	}
	if err := repository.CompleteOperationStep(
		context.Background(),
		claim.ID,
		"worker-one",
		claim.Step,
		now.Add(2*time.Second),
	); err != nil {
		t.Fatalf("complete draining: %v", err)
	}
	claim, err = repository.ClaimNextOperation(
		context.Background(),
		"worker-one",
		now.Add(3*time.Second),
		time.Minute,
	)
	if err != nil || claim.Step != domain.StepUnpublishDevice {
		t.Fatalf("publication claim = %#v, %v", claim, err)
	}
}

func TestScheduleOperationRejectsBusyOrInvalidState(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "schedule-busy", false)
	input := domain.OperationInput{
		ID:             "op-stop",
		InstanceID:     reservation.InstanceID,
		IdempotencyKey: "stop-request",
		RequestHash:    "abcdef",
		Type:           domain.OperationStop,
		CreatedAt:      time.Now().UTC(),
	}
	if _, err := repository.ScheduleOperation(
		context.Background(),
		input,
	); !errors.Is(err, domain.ErrInstanceState) {
		t.Fatalf("requested-state ScheduleOperation() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE instances SET observed_state = 'available' WHERE id = ?",
		reservation.InstanceID,
	); err != nil {
		t.Fatalf("set available: %v", err)
	}
	if _, err := repository.ScheduleOperation(
		context.Background(),
		input,
	); !errors.Is(err, domain.ErrInstanceBusy) {
		t.Fatalf("busy ScheduleOperation() error = %v", err)
	}
}

func TestCancelInitialLifecycleOperationRestoresPreviousDesiredState(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "cancel-stop", false)
	if _, err := db.Exec(
		"UPDATE operations SET status = 'succeeded' WHERE id = ?",
		reservation.OperationID,
	); err != nil {
		t.Fatalf("complete create operation: %v", err)
	}
	if _, err := db.Exec(`
		UPDATE instances
		SET desired_state = 'running', observed_state = 'available'
		WHERE id = ?
	`, reservation.InstanceID); err != nil {
		t.Fatalf("seed available instance: %v", err)
	}
	operation, err := repository.ScheduleOperation(
		context.Background(),
		domain.OperationInput{
			ID:             "op-cancel-stop-lifecycle",
			InstanceID:     reservation.InstanceID,
			IdempotencyKey: "cancel-stop-one",
			RequestHash:    "cancel-stop-hash",
			Type:           domain.OperationStop,
			CreatedAt:      time.Now().UTC(),
		},
	)
	if err != nil {
		t.Fatalf("ScheduleOperation() error = %v", err)
	}
	if err := repository.RequestOperationCancel(
		context.Background(),
		operation.OperationID,
		time.Now().UTC(),
	); err != nil {
		t.Fatalf("RequestOperationCancel() error = %v", err)
	}
	var status string
	var desired string
	if err := db.QueryRow(`
		SELECT operations.status, instances.desired_state
		FROM operations
		JOIN instances ON instances.id = operations.instance_id
		WHERE operations.id = ?
	`, operation.OperationID).Scan(&status, &desired); err != nil {
		t.Fatalf("query canceled lifecycle operation: %v", err)
	}
	if status != "canceled" || desired != "running" {
		t.Fatalf("status=%s desired=%s", status, desired)
	}
}
