package store

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestOperationLeaseExpiresAndAnotherWorkerResumesCheckpoint(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("lease", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	now := time.Date(2026, time.July, 24, 14, 0, 0, 0, time.UTC)
	first, err := repository.ClaimNextOperation(
		context.Background(),
		"worker-1",
		now,
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("first ClaimNextOperation() error = %v", err)
	}
	if first.ID != reservation.OperationID || first.Step != domain.StepPrepareData {
		t.Fatalf("first claim = %#v", first)
	}
	if _, err := repository.ClaimNextOperation(
		context.Background(),
		"worker-2",
		now.Add(29*time.Second),
		30*time.Second,
	); !errors.Is(err, domain.ErrNoOperation) {
		t.Fatalf("unexpired lease claim error = %v", err)
	}
	if err := repository.CompleteOperationStep(
		context.Background(),
		first.ID,
		"worker-1",
		first.Step,
		now.Add(30*time.Second),
	); !errors.Is(err, domain.ErrLeaseLost) {
		t.Fatalf("expired owner checkpoint error = %v", err)
	}
	second, err := repository.ClaimNextOperation(
		context.Background(),
		"worker-2",
		now.Add(30*time.Second),
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("expired lease claim error = %v", err)
	}
	if second.ID != first.ID || second.Step != first.Step {
		t.Fatalf("resumed claim = %#v, first = %#v", second, first)
	}
	if err := repository.CompleteOperationStep(
		context.Background(),
		first.ID,
		"worker-1",
		first.Step,
		now.Add(31*time.Second),
	); !errors.Is(err, domain.ErrLeaseLost) {
		t.Fatalf("stale worker checkpoint error = %v", err)
	}
	if err := repository.CompleteOperationStep(
		context.Background(),
		second.ID,
		"worker-2",
		second.Step,
		now.Add(31*time.Second),
	); err != nil {
		t.Fatalf("new owner checkpoint error = %v", err)
	}

	var status string
	var stepIndex int
	var claimCount int
	if err := db.QueryRow(
		"SELECT status, step_index, claim_count FROM operations WHERE id = ?",
		first.ID,
	).Scan(&status, &stepIndex, &claimCount); err != nil {
		t.Fatalf("query checkpoint: %v", err)
	}
	if status != "queued" || stepIndex != 1 || claimCount != 2 {
		t.Fatalf(
			"status=%s stepIndex=%d claimCount=%d",
			status,
			stepIndex,
			claimCount,
		)
	}
}

func TestOperationLeaseRenewalPreventsPrematureTakeover(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	if _, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("renew", 56000, 56000, 20000, 20000),
	); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	now := time.Date(2026, time.July, 24, 14, 0, 0, 0, time.UTC)
	operation, err := repository.ClaimNextOperation(
		context.Background(),
		"worker-1",
		now,
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("ClaimNextOperation() error = %v", err)
	}
	if err := repository.RenewOperationLease(
		context.Background(),
		operation.ID,
		"worker-1",
		now,
		now,
	); err == nil {
		t.Fatal("past lease renewal accepted")
	}
	if err := repository.RenewOperationLease(
		context.Background(),
		operation.ID,
		"worker-1",
		now.Add(time.Minute),
		now.Add(10*time.Second),
	); err != nil {
		t.Fatalf("RenewOperationLease() error = %v", err)
	}
	if _, err := repository.ClaimNextOperation(
		context.Background(),
		"worker-2",
		now.Add(45*time.Second),
		30*time.Second,
	); !errors.Is(err, domain.ErrNoOperation) {
		t.Fatalf("renewed lease takeover error = %v", err)
	}
}

func TestOperationCompletesEveryPlannedStepExactlyOnce(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("complete", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	plan, err := domain.PlanOperation(domain.OperationCreate, false)
	if err != nil {
		t.Fatalf("PlanOperation() error = %v", err)
	}
	now := time.Date(2026, time.July, 24, 14, 0, 0, 0, time.UTC)
	for index, expectedStep := range plan.Steps {
		operation, err := repository.ClaimNextOperation(
			context.Background(),
			"worker",
			now.Add(time.Duration(index)*time.Second),
			30*time.Second,
		)
		if err != nil {
			t.Fatalf("claim step %d: %v", index, err)
		}
		if operation.StepIndex != index || operation.Step != expectedStep {
			t.Fatalf("step %d claim = %#v", index, operation)
		}
		if err := repository.CompleteOperationStep(
			context.Background(),
			operation.ID,
			"worker",
			operation.Step,
			now.Add(time.Duration(index)*time.Second),
		); err != nil {
			t.Fatalf("complete step %d: %v", index, err)
		}
	}
	var status string
	var stepIndex int
	if err := db.QueryRow(
		"SELECT status, step_index FROM operations WHERE id = ?",
		reservation.OperationID,
	).Scan(&status, &stepIndex); err != nil {
		t.Fatalf("query completed operation: %v", err)
	}
	if status != "succeeded" || stepIndex != len(plan.Steps) {
		t.Fatalf("status=%s stepIndex=%d", status, stepIndex)
	}
	var completedAudits int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM audit_events WHERE action = 'operation.step.completed'",
	).Scan(&completedAudits); err != nil {
		t.Fatalf("count completed audits: %v", err)
	}
	if completedAudits != len(plan.Steps) {
		t.Fatalf("completed audit count = %d", completedAudits)
	}
}

func TestOperationFailureUsesRetryTimeAndStopsAtBudget(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("retry", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE operations SET max_attempts = 2 WHERE id = ?",
		reservation.OperationID,
	); err != nil {
		t.Fatalf("set retry budget: %v", err)
	}
	now := time.Date(2026, time.July, 24, 14, 0, 0, 0, time.UTC)
	operation, err := repository.ClaimNextOperation(
		context.Background(),
		"worker",
		now,
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("first claim: %v", err)
	}
	retryAt := now.Add(time.Minute)
	failure := domain.StepFailure{
		Code:      "DOCKER_UNAVAILABLE",
		Detail:    "temporary failure",
		Retryable: true,
	}
	if err := repository.FailOperationStep(
		context.Background(),
		operation.ID,
		"worker",
		failure,
		retryAt,
		now,
	); err != nil {
		t.Fatalf("first failure: %v", err)
	}
	if _, err := repository.ClaimNextOperation(
		context.Background(),
		"worker",
		retryAt.Add(-time.Nanosecond),
		30*time.Second,
	); !errors.Is(err, domain.ErrNoOperation) {
		t.Fatalf("early retry claim error = %v", err)
	}
	operation, err = repository.ClaimNextOperation(
		context.Background(),
		"worker",
		retryAt,
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("retry claim: %v", err)
	}
	if operation.Attempt != 1 {
		t.Fatalf("retry attempt = %d", operation.Attempt)
	}
	if err := repository.FailOperationStep(
		context.Background(),
		operation.ID,
		"worker",
		failure,
		retryAt.Add(time.Minute),
		retryAt,
	); err != nil {
		t.Fatalf("second failure: %v", err)
	}
	var status string
	var attempts int
	var nextAttempt any
	if err := db.QueryRow(
		"SELECT status, attempt, next_attempt_at FROM operations WHERE id = ?",
		operation.ID,
	).Scan(&status, &attempts, &nextAttempt); err != nil {
		t.Fatalf("query failed operation: %v", err)
	}
	if status != "failed" || attempts != 2 || nextAttempt != nil {
		t.Fatalf("status=%s attempts=%d nextAttempt=%v", status, attempts, nextAttempt)
	}
	var instanceState string
	var healthState string
	if err := db.QueryRow(
		"SELECT observed_state, health_state FROM instances WHERE id = ?",
		reservation.InstanceID,
	).Scan(&instanceState, &healthState); err != nil {
		t.Fatalf("query terminally failed instance: %v", err)
	}
	if instanceState != "error" || healthState != "error" {
		t.Fatalf("instance state=%s health=%s", instanceState, healthState)
	}
	var failureAudits int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM audit_events WHERE action = 'operation.step.failed'",
	).Scan(&failureAudits); err != nil {
		t.Fatalf("count failure audits: %v", err)
	}
	if failureAudits != 2 {
		t.Fatalf("failure audit count = %d", failureAudits)
	}
}

func TestCancelOnlyInitialQueuedOperationsAndReleaseCreateReservation(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	queued, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("cancel-queued", 56000, 56001, 20000, 20001),
	)
	if err != nil {
		t.Fatalf("reserve queued: %v", err)
	}
	now := time.Date(2026, time.July, 24, 14, 0, 0, 0, time.UTC)
	if err := repository.RequestOperationCancel(
		context.Background(),
		queued.OperationID,
		now,
	); err != nil {
		t.Fatalf("cancel queued: %v", err)
	}

	running, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("cancel-running", 56000, 56001, 20000, 20001),
	)
	if err != nil {
		t.Fatalf("reserve running: %v", err)
	}
	operation, err := repository.ClaimNextOperation(
		context.Background(),
		"worker",
		now,
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("claim running: %v", err)
	}
	if operation.ID != running.OperationID {
		t.Fatalf("claimed %s, want %s", operation.ID, running.OperationID)
	}
	if err := repository.RequestOperationCancel(
		context.Background(),
		running.OperationID,
		now,
	); !errors.Is(err, domain.ErrOperationNotCancelable) {
		t.Fatalf("cancel running error = %v", err)
	}
	var queuedStatus string
	var desired string
	var observed string
	var allocationReleased bool
	if err := db.QueryRow(`
		SELECT operations.status, instances.desired_state, instances.observed_state,
		       allocations.released_at IS NOT NULL
		FROM operations
		JOIN instances ON instances.id = operations.instance_id
		JOIN allocations ON allocations.instance_id = instances.id
		WHERE operations.id = ?
	`, queued.OperationID).Scan(
		&queuedStatus,
		&desired,
		&observed,
		&allocationReleased,
	); err != nil {
		t.Fatalf("query canceled create: %v", err)
	}
	if queuedStatus != "canceled" || desired != "deleted" ||
		observed != "deleted" || !allocationReleased {
		t.Fatalf(
			"queued status=%s desired=%s observed=%s released=%t",
			queuedStatus,
			desired,
			observed,
			allocationReleased,
		)
	}
	var runningStatus string
	if err := db.QueryRow(
		"SELECT status FROM operations WHERE id = ?",
		running.OperationID,
	).Scan(&runningStatus); err != nil {
		t.Fatalf("query running operation: %v", err)
	}
	if runningStatus != "running" || operation.ID != running.OperationID {
		t.Fatalf("running status=%s operation=%#v", runningStatus, operation)
	}
	var cancelAudits int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM audit_events WHERE action = 'operation.cancel.requested'",
	).Scan(&cancelAudits); err != nil {
		t.Fatalf("count cancel audits: %v", err)
	}
	if cancelAudits != 1 {
		t.Fatalf("cancel audit count = %d", cancelAudits)
	}
}

func TestConcurrentClaimHasSingleWinner(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	if _, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("claim-race", 56000, 56000, 20000, 20000),
	); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	now := time.Date(2026, time.July, 24, 14, 0, 0, 0, time.UTC)
	var workers sync.WaitGroup
	results := make(chan error, 2)
	for _, workerID := range []string{"worker-1", "worker-2"} {
		workers.Add(1)
		go func(workerID string) {
			defer workers.Done()
			_, err := repository.ClaimNextOperation(
				context.Background(),
				workerID,
				now,
				30*time.Second,
			)
			results <- err
		}(workerID)
	}
	workers.Wait()
	close(results)
	successes := 0
	noOperation := 0
	for err := range results {
		switch {
		case err == nil:
			successes++
		case errors.Is(err, domain.ErrNoOperation):
			noOperation++
		default:
			t.Fatalf("unexpected claim error: %v", err)
		}
	}
	if successes != 1 || noOperation != 1 {
		t.Fatalf("successes=%d noOperation=%d", successes, noOperation)
	}
}

func TestDatabaseRejectsTwoActiveOperationsForOneInstance(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("active-lock", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	now := time.Now().UTC().Format(timeLayout)
	if _, err := db.Exec(`
		INSERT INTO operations(
			id, instance_id, operation_type, status, current_step,
			created_at, updated_at
		) VALUES ('op-conflict', ?, 'stop', 'queued', 'reserved', ?, ?)
	`, reservation.InstanceID, now, now); err == nil {
		t.Fatal("database accepted two active operations for one instance")
	}
}
