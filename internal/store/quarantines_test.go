package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func quarantineInput(
	reservation domain.Reservation,
	now time.Time,
) domain.QuarantineInput {
	return domain.QuarantineInput{
		ID:             "q-" + reservation.InstanceID,
		OperationID:    reservation.OperationID,
		InstanceID:     reservation.InstanceID,
		SourceDataPath: reservation.DataPath,
		QuarantineRoot: "/srv/redroid/quarantine",
		ProjectID:      reservation.ProjectID,
		CreatedAt:      now,
		RetentionUntil: now.Add(4 * time.Hour),
	}
}

func reserveOperationForQuarantine(
	t *testing.T,
	repository *Repository,
	operationType domain.OperationType,
	suffix string,
	projectMin int,
	projectMax int,
) domain.Reservation {
	t.Helper()
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput(suffix, 56000, 56009, projectMin, projectMax),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if _, err := repository.db.Exec(
		"UPDATE operations SET operation_type = ? WHERE id = ?",
		operationType,
		reservation.OperationID,
	); err != nil {
		t.Fatalf("set operation type: %v", err)
	}
	return reservation
}

func TestReserveQuarantineIsIdempotentAndChecksAllocation(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationDelete,
		"quarantine",
		20000,
		20009,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	input := quarantineInput(reservation, now)
	first, err := repository.ReserveQuarantine(context.Background(), input)
	if err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	second, err := repository.ReserveQuarantine(context.Background(), input)
	if err != nil {
		t.Fatalf("second ReserveQuarantine() error = %v", err)
	}
	if !second.Reused ||
		first.ID != second.ID ||
		first.QuarantinePath != second.QuarantinePath ||
		first.ProjectID != second.ProjectID {
		t.Fatalf("first=%#v second=%#v", first, second)
	}
	changed := input
	changed.ProjectID++
	if _, err := repository.ReserveQuarantine(
		context.Background(),
		changed,
	); !errors.Is(err, domain.ErrQuarantineConflict) {
		t.Fatalf("changed quarantine error = %v", err)
	}
	if countRows(t, db, "quarantines") != 1 {
		t.Fatal("idempotent quarantine created extra rows")
	}
}

func TestReserveQuarantineSupersedesInertOrphanOnRecycledProject(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationDelete,
		"orphan-supersede",
		20000,
		20009,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	firstOp := reservation.OperationID

	// First delete attempt reserves a quarantine, then its operation fails
	// before the filesystem move — an inert "reserved" orphan on this project.
	if _, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	); err != nil {
		t.Fatalf("first ReserveQuarantine() error = %v", err)
	}
	if _, err := repository.db.Exec(
		"UPDATE operations SET status = 'failed' WHERE id = ?",
		firstOp,
	); err != nil {
		t.Fatalf("fail first operation: %v", err)
	}

	// A fresh delete operation on the same instance and same recycled project.
	secondOp := firstOp + "-retry"
	if _, err := repository.db.Exec(`
		INSERT INTO operations(
			id, instance_id, operation_type, status,
			idempotency_key, request_hash, request_json,
			current_step, attempt, step_index, max_attempts,
			created_at, updated_at
		)
		SELECT ?, instance_id, operation_type, 'running',
			?, request_hash, request_json,
			current_step, 0, step_index, max_attempts,
			created_at, updated_at
		FROM operations WHERE id = ?
	`, secondOp, secondOp+"-idem", firstOp); err != nil {
		t.Fatalf("insert retry operation: %v", err)
	}

	retryInput := quarantineInput(reservation, now.Add(time.Minute))
	retryInput.OperationID = secondOp
	retryInput.ID = "q-" + secondOp
	adopted, err := repository.ReserveQuarantine(context.Background(), retryInput)
	if err != nil {
		t.Fatalf("retry ReserveQuarantine() error = %v", err)
	}
	if adopted.OperationID != secondOp ||
		adopted.Status != domain.QuarantineReserved {
		t.Fatalf("adopted quarantine = %#v", adopted)
	}
	if countRows(t, db, "quarantines") != 1 {
		t.Fatalf(
			"expected one live quarantine after supersede, got %d",
			countRows(t, db, "quarantines"),
		)
	}
	if _, found, err := findQuarantineByOperation(
		context.Background(),
		db,
		firstOp,
	); err != nil {
		t.Fatalf("find orphan: %v", err)
	} else if found {
		t.Fatal("orphan quarantine still present after supersede")
	}
}

func TestReserveQuarantineKeepsConflictWhenPriorMovedData(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationDelete,
		"moved-conflict",
		20000,
		20009,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	firstOp := reservation.OperationID
	if _, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	); err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	// The prior attempt already moved data into quarantine before its operation
	// failed. That row is NOT inert — dropping it would strand data on disk — so
	// a fresh attempt must still see a conflict rather than supersede it.
	if _, err := repository.db.Exec(
		"UPDATE quarantines SET status = 'moved', moved_at = ? WHERE operation_id = ?",
		now.Format(timeLayout),
		firstOp,
	); err != nil {
		t.Fatalf("mark quarantine moved: %v", err)
	}
	if _, err := repository.db.Exec(
		"UPDATE operations SET status = 'failed' WHERE id = ?",
		firstOp,
	); err != nil {
		t.Fatalf("fail first operation: %v", err)
	}

	secondOp := firstOp + "-retry"
	if _, err := repository.db.Exec(`
		INSERT INTO operations(
			id, instance_id, operation_type, status,
			idempotency_key, request_hash, request_json,
			current_step, attempt, step_index, max_attempts,
			created_at, updated_at
		)
		SELECT ?, instance_id, operation_type, 'running',
			?, request_hash, request_json,
			current_step, 0, step_index, max_attempts,
			created_at, updated_at
		FROM operations WHERE id = ?
	`, secondOp, secondOp+"-idem", firstOp); err != nil {
		t.Fatalf("insert retry operation: %v", err)
	}
	secondInput := quarantineInput(reservation, now.Add(time.Minute))
	secondInput.OperationID = secondOp
	secondInput.ID = "q-" + secondOp
	if _, err := repository.ReserveQuarantine(
		context.Background(),
		secondInput,
	); !errors.Is(err, domain.ErrQuarantineConflict) {
		t.Fatalf("retry reservation error = %v, want conflict", err)
	}
	if countRows(t, db, "quarantines") != 1 {
		t.Fatalf(
			"moved reservation must remain the only row, got %d",
			countRows(t, db, "quarantines"),
		)
	}
}

func TestReserveQuarantineAllowsLeaseReclaim(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationReclaim,
		"lease-reclaim-quarantine",
		20000,
		20001,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)

	quarantine, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	)
	if err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	if quarantine.OperationID != reservation.OperationID ||
		quarantine.ProjectID != reservation.ProjectID ||
		quarantine.Status != domain.QuarantineReserved {
		t.Fatalf("reclaim quarantine = %#v", quarantine)
	}
}

func TestResetRotatesProjectWhileQuarantineKeepsOriginalReserved(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationReset,
		"rotate",
		20000,
		20001,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	quarantine, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	)
	if err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	if err := repository.MarkQuarantineMoved(
		context.Background(),
		quarantine.ID,
		now.Add(time.Minute),
	); err != nil {
		t.Fatalf("MarkQuarantineMoved() error = %v", err)
	}
	replacement, err := repository.RotateProjectAllocation(
		context.Background(),
		quarantine.ID,
		20000,
		20001,
		now.Add(2*time.Minute),
	)
	if err != nil {
		t.Fatalf("RotateProjectAllocation() error = %v", err)
	}
	if replacement != 20001 {
		t.Fatalf("replacement project = %d", replacement)
	}
	replayed, err := repository.RotateProjectAllocation(
		context.Background(),
		quarantine.ID,
		20000,
		20001,
		now.Add(3*time.Minute),
	)
	if err != nil || replayed != replacement {
		t.Fatalf("replayed rotation = %d, %v", replayed, err)
	}
	var allocationProject int
	if err := db.QueryRow(
		"SELECT project_id FROM allocations WHERE instance_id = ?",
		reservation.InstanceID,
	).Scan(&allocationProject); err != nil {
		t.Fatalf("load allocation project: %v", err)
	}
	if allocationProject != replacement {
		t.Fatalf("allocation project = %d", allocationProject)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatalf("Begin() error = %v", err)
	}
	defer tx.Rollback()
	if _, err := nextAvailable(
		context.Background(),
		tx,
		"project_id",
		20000,
		20001,
	); !errors.Is(err, domain.ErrCapacityExhausted) {
		t.Fatalf("held project pool error = %v", err)
	}
}

func TestDeleteReleasesAllocationButQuarantineHoldsProjectUntilCleanup(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationDelete,
		"delete",
		20000,
		20001,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	quarantine, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	)
	if err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	if err := repository.MarkQuarantineMoved(
		context.Background(),
		quarantine.ID,
		now.Add(time.Minute),
	); err != nil {
		t.Fatalf("MarkQuarantineMoved() error = %v", err)
	}
	if err := repository.ReleaseAllocationToQuarantine(
		context.Background(),
		quarantine.ID,
		now.Add(2*time.Minute),
	); err != nil {
		t.Fatalf("ReleaseAllocationToQuarantine() error = %v", err)
	}
	replacementReservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("after-delete", 56000, 56000, 20000, 20001),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() after delete error = %v", err)
	}
	if replacementReservation.ADBPort != 56000 ||
		replacementReservation.ProjectID != 20001 {
		t.Fatalf("replacement reservation = %#v", replacementReservation)
	}
	claimed, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-delete",
		now.Add(4*time.Hour),
		time.Minute,
	)
	if err != nil || claimed.ID != quarantine.ID {
		t.Fatalf("ClaimNextQuarantineCleanup() = %#v, %v", claimed, err)
	}
	if err := repository.CompleteClaimedQuarantineCleanup(
		context.Background(),
		quarantine.ID,
		"cleanup-delete",
		now.Add(4*time.Hour+30*time.Second),
	); err != nil {
		t.Fatalf("CompleteClaimedQuarantineCleanup() error = %v", err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatalf("second Begin() error = %v", err)
	}
	defer tx.Rollback()
	project, err := nextAvailable(context.Background(), tx, "project_id", 20000, 20000)
	if err != nil || project != 20000 {
		t.Fatalf("project after cleanup = %d, %v", project, err)
	}
}

func TestQuarantineRejectsInvalidTransitions(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationDelete,
		"state",
		20000,
		20001,
	)
	now := time.Now().UTC()
	quarantine, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	)
	if err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	if err := repository.ReleaseAllocationToQuarantine(
		context.Background(),
		quarantine.ID,
		now,
	); !errors.Is(err, domain.ErrQuarantineState) {
		t.Fatalf("early allocation release error = %v", err)
	}
	if err := repository.CompleteClaimedQuarantineCleanup(
		context.Background(),
		quarantine.ID,
		"missing-worker",
		now,
	); !errors.Is(err, domain.ErrQuarantineLeaseLost) {
		t.Fatalf("early cleanup error = %v", err)
	}
	if _, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-state",
		now,
		time.Minute,
	); !errors.Is(err, domain.ErrNoQuarantineCleanup) {
		t.Fatalf("cleanup before retention error = %v", err)
	}
}

func TestClaimNextQuarantineCleanupEnforcesDueTimeAndLease(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationDelete,
		"cleanup-queue",
		20000,
		20001,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	quarantine, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	)
	if err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	if err := repository.MarkQuarantineMoved(
		context.Background(),
		quarantine.ID,
		now.Add(time.Minute),
	); err != nil {
		t.Fatalf("MarkQuarantineMoved() error = %v", err)
	}
	if _, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-one",
		now.Add(4*time.Hour-time.Nanosecond),
		time.Minute,
	); !errors.Is(err, domain.ErrNoQuarantineCleanup) {
		t.Fatalf("early cleanup claim error = %v", err)
	}
	due, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-one",
		now.Add(4*time.Hour),
		time.Minute,
	)
	if err != nil ||
		due.ID != quarantine.ID ||
		due.Status != domain.QuarantineCleaning ||
		due.CleanupClaimCount != 1 {
		t.Fatalf("due quarantine = %#v, %v", due, err)
	}
	if _, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-two",
		now.Add(4*time.Hour+30*time.Second),
		time.Minute,
	); !errors.Is(err, domain.ErrNoQuarantineCleanup) {
		t.Fatalf("concurrent cleanup claim error = %v", err)
	}
	recovery, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-two",
		now.Add(4*time.Hour+time.Minute),
		time.Minute,
	)
	if err != nil ||
		recovery.ID != quarantine.ID ||
		recovery.Status != domain.QuarantineCleaning ||
		recovery.CleanupClaimCount != 2 {
		t.Fatalf("recovery quarantine = %#v, %v", recovery, err)
	}
	if err := repository.CompleteClaimedQuarantineCleanup(
		context.Background(),
		quarantine.ID,
		"cleanup-one",
		now.Add(4*time.Hour+time.Minute+time.Second),
	); !errors.Is(err, domain.ErrQuarantineLeaseLost) {
		t.Fatalf("stale worker completion error = %v", err)
	}
}

func TestQuarantineCleanupFailureBackoffAndBudgetAreDurable(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationDelete,
		"cleanup-retry",
		20000,
		20001,
	)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	quarantine, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	)
	if err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	if err := repository.MarkQuarantineMoved(
		context.Background(),
		quarantine.ID,
		now.Add(time.Minute),
	); err != nil {
		t.Fatalf("MarkQuarantineMoved() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE quarantines SET cleanup_max_attempts = 2 WHERE id = ?",
		quarantine.ID,
	); err != nil {
		t.Fatalf("set cleanup failure budget: %v", err)
	}
	due := now.Add(4 * time.Hour)
	if _, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-one",
		due,
		time.Minute,
	); err != nil {
		t.Fatalf("first cleanup claim error = %v", err)
	}
	retryAt := due.Add(10 * time.Minute)
	failure := domain.StepFailure{
		Code:      "QUARANTINE_IO",
		Detail:    "temporary IO failure",
		Retryable: true,
	}
	if err := repository.FailClaimedQuarantineCleanup(
		context.Background(),
		quarantine.ID,
		"cleanup-one",
		failure,
		retryAt,
		due.Add(10*time.Second),
	); err != nil {
		t.Fatalf("first cleanup failure error = %v", err)
	}
	if _, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-two",
		retryAt.Add(-time.Nanosecond),
		time.Minute,
	); !errors.Is(err, domain.ErrNoQuarantineCleanup) {
		t.Fatalf("early retry claim error = %v", err)
	}
	retry, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-two",
		retryAt,
		time.Minute,
	)
	if err != nil ||
		retry.CleanupAttempt != 1 ||
		retry.CleanupMaxAttempts != 2 ||
		retry.CleanupClaimCount != 2 {
		t.Fatalf("retry cleanup = %#v, %v", retry, err)
	}
	if err := repository.FailClaimedQuarantineCleanup(
		context.Background(),
		quarantine.ID,
		"cleanup-one",
		failure,
		retryAt.Add(time.Hour),
		retryAt.Add(time.Second),
	); !errors.Is(err, domain.ErrQuarantineLeaseLost) {
		t.Fatalf("stale worker failure error = %v", err)
	}
	if err := repository.FailClaimedQuarantineCleanup(
		context.Background(),
		quarantine.ID,
		"cleanup-two",
		failure,
		retryAt.Add(time.Hour),
		retryAt.Add(time.Second),
	); err != nil {
		t.Fatalf("budget exhaustion failure error = %v", err)
	}
	var status string
	var attempt int
	var nextAttempt any
	var lastError string
	if err := db.QueryRow(`
		SELECT status, cleanup_attempt, cleanup_next_attempt_at, last_error
		FROM quarantines WHERE id = ?
	`, quarantine.ID).Scan(&status, &attempt, &nextAttempt, &lastError); err != nil {
		t.Fatalf("load failed cleanup: %v", err)
	}
	if status != string(domain.QuarantineFailed) ||
		attempt != 2 ||
		nextAttempt != nil ||
		lastError != "QUARANTINE_IO: temporary IO failure" {
		t.Fatalf(
			"status=%q attempt=%d next=%v last_error=%q",
			status,
			attempt,
			nextAttempt,
			lastError,
		)
	}
	if _, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-three",
		retryAt.Add(2*time.Hour),
		time.Minute,
	); !errors.Is(err, domain.ErrNoQuarantineCleanup) {
		t.Fatalf("failed cleanup was claimable: %v", err)
	}
	requeuedAt := retryAt.Add(3 * time.Hour)
	if err := repository.RequeueFailedQuarantineCleanup(
		context.Background(),
		quarantine.ID,
		true,
		requeuedAt,
	); err != nil {
		t.Fatalf("RequeueFailedQuarantineCleanup() error = %v", err)
	}
	requeued, err := repository.ClaimNextQuarantineCleanup(
		context.Background(),
		"cleanup-manual",
		requeuedAt,
		time.Minute,
	)
	if err != nil || requeued.CleanupAttempt != 0 {
		t.Fatalf("requeued cleanup = %#v, %v", requeued, err)
	}
}
