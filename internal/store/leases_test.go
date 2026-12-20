package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func leasedInstance(
	t *testing.T,
	repository *Repository,
	suffix string,
	publish bool,
) domain.Reservation {
	t.Helper()
	input := reservationInput(suffix, 56000, 56009, 20000, 20009)
	input.Spec.Publish = publish
	reservation, err := repository.ReserveCreate(context.Background(), input)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	return reservation
}

func leaseInput(instanceID string, now time.Time) domain.LeaseInput {
	return domain.LeaseInput{
		InstanceID:    instanceID,
		ExpiresAt:     now.Add(2 * time.Hour),
		MaxExpiresAt:  now.Add(24 * time.Hour),
		ReclaimPolicy: domain.ReclaimResetThenStop,
		CreatedAt:     now,
	}
}

func TestLeaseCreationAndRenewalAreBoundedAndIdempotent(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "lease-renew", true)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	input := leaseInput(reservation.InstanceID, now)
	if err := repository.CreateLease(context.Background(), input); err != nil {
		t.Fatalf("CreateLease() error = %v", err)
	}
	if err := repository.CreateLease(context.Background(), input); err != nil {
		t.Fatalf("idempotent CreateLease() error = %v", err)
	}
	if err := repository.RenewLease(
		context.Background(),
		reservation.InstanceID,
		now.Add(4*time.Hour),
		now.Add(time.Hour),
	); err != nil {
		t.Fatalf("RenewLease() error = %v", err)
	}
	if err := repository.RenewLease(
		context.Background(),
		reservation.InstanceID,
		now.Add(25*time.Hour),
		now.Add(time.Hour),
	); !errors.Is(err, domain.ErrLeaseState) {
		t.Fatalf("over-limit RenewLease() error = %v", err)
	}
	var expires string
	var status string
	if err := db.QueryRow(`
		SELECT expires_at, status FROM instance_leases
		WHERE instance_id = ?
	`, reservation.InstanceID).Scan(&expires, &status); err != nil {
		t.Fatalf("load renewed lease: %v", err)
	}
	if expires != now.Add(4*time.Hour).Format(timeLayout) ||
		status != string(domain.LeaseActive) {
		t.Fatalf("expires=%q status=%q", expires, status)
	}
}

func TestLeaseClaimGraceAndRenewalCancelStaleReaper(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "lease-grace", true)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	input := leaseInput(reservation.InstanceID, now)
	if err := repository.CreateLease(context.Background(), input); err != nil {
		t.Fatalf("CreateLease() error = %v", err)
	}
	if _, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-one",
		input.ExpiresAt.Add(-time.Nanosecond),
		time.Minute,
	); !errors.Is(err, domain.ErrNoOperation) {
		t.Fatalf("early claim error = %v", err)
	}
	claim, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-one",
		input.ExpiresAt,
		time.Minute,
	)
	if err != nil ||
		claim.InstanceID != reservation.InstanceID ||
		claim.ADBPort != reservation.ADBPort ||
		!claim.Publish ||
		claim.ReaperClaimCount != 1 {
		t.Fatalf("claim = %#v, %v", claim, err)
	}
	if _, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-two",
		input.ExpiresAt.Add(30*time.Second),
		time.Minute,
	); !errors.Is(err, domain.ErrNoOperation) {
		t.Fatalf("concurrent claim error = %v", err)
	}
	graceUntil := input.ExpiresAt.Add(15 * time.Minute)
	if err := repository.DeferClaimedLeaseForGrace(
		context.Background(),
		reservation.InstanceID,
		"reaper-one",
		graceUntil,
		input.ExpiresAt.Add(10*time.Second),
	); err != nil {
		t.Fatalf("DeferClaimedLeaseForGrace() error = %v", err)
	}
	if _, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-two",
		graceUntil.Add(-time.Nanosecond),
		time.Minute,
	); !errors.Is(err, domain.ErrNoOperation) {
		t.Fatalf("early grace claim error = %v", err)
	}
	claim, err = repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-two",
		graceUntil,
		time.Minute,
	)
	if err != nil || claim.Status != domain.LeaseGrace {
		t.Fatalf("grace claim = %#v, %v", claim, err)
	}
	if err := repository.RenewLease(
		context.Background(),
		reservation.InstanceID,
		now.Add(5*time.Hour),
		graceUntil.Add(10*time.Second),
	); err != nil {
		t.Fatalf("RenewLease() during grace error = %v", err)
	}
	if err := repository.ScheduleClaimedLeaseReclaim(
		context.Background(),
		claim,
		"reaper-two",
		"op-stale-reclaim",
		graceUntil.Add(20*time.Second),
	); !errors.Is(err, domain.ErrReaperLeaseLost) {
		t.Fatalf("stale reaper scheduling error = %v", err)
	}
}

func TestScheduleClaimedLeaseReclaimIsAtomic(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "lease-schedule", true)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	input := leaseInput(reservation.InstanceID, now)
	if err := repository.CreateLease(context.Background(), input); err != nil {
		t.Fatalf("CreateLease() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE operations SET status = 'succeeded' WHERE instance_id = ?",
		reservation.InstanceID,
	); err != nil {
		t.Fatalf("complete create operation: %v", err)
	}
	claim, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-one",
		input.ExpiresAt,
		time.Minute,
	)
	if err != nil {
		t.Fatalf("ClaimNextExpiredLease() error = %v", err)
	}
	if err := repository.ScheduleClaimedLeaseReclaim(
		context.Background(),
		claim,
		"reaper-one",
		"op-lease-reclaim",
		input.ExpiresAt.Add(10*time.Second),
	); err != nil {
		t.Fatalf("ScheduleClaimedLeaseReclaim() error = %v", err)
	}
	var leaseStatus string
	if err := db.QueryRow(`
		SELECT status FROM instance_leases WHERE instance_id = ?
	`, reservation.InstanceID).Scan(&leaseStatus); err != nil {
		t.Fatalf("load lease status: %v", err)
	}
	var operationType string
	var requestJSON string
	if err := db.QueryRow(`
		SELECT operation_type, request_json FROM operations
		WHERE id = 'op-lease-reclaim'
	`).Scan(&operationType, &requestJSON); err != nil {
		t.Fatalf("load reclaim operation: %v", err)
	}
	if leaseStatus != string(domain.LeaseReclaiming) ||
		operationType != string(domain.OperationReclaim) ||
		requestJSON != `{"resetData":true,"publish":true}` {
		t.Fatalf(
			"lease=%q operation=%q request=%q",
			leaseStatus,
			operationType,
			requestJSON,
		)
	}
	plan, err := operationPlan(domain.OperationReclaim, requestJSON)
	if err != nil {
		t.Fatalf("operationPlan() error = %v", err)
	}
	if plan.Steps[1] != domain.StepUnpublishDevice ||
		plan.Steps[len(plan.Steps)-1] != domain.StepMarkStopped {
		t.Fatalf("reclaim plan = %#v", plan.Steps)
	}
}

func TestLeaseRetryTimeAndTakeoverAreDurable(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "lease-retry", false)
	now := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	input := leaseInput(reservation.InstanceID, now)
	if err := repository.CreateLease(context.Background(), input); err != nil {
		t.Fatalf("CreateLease() error = %v", err)
	}
	claim, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-one",
		input.ExpiresAt,
		time.Minute,
	)
	if err != nil {
		t.Fatalf("ClaimNextExpiredLease() error = %v", err)
	}
	retryAt := input.ExpiresAt.Add(10 * time.Minute)
	if err := repository.RetryClaimedLease(
		context.Background(),
		claim.InstanceID,
		"reaper-one",
		"provider adb unavailable",
		retryAt,
		input.ExpiresAt.Add(10*time.Second),
	); err != nil {
		t.Fatalf("RetryClaimedLease() error = %v", err)
	}
	if _, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-two",
		retryAt.Add(-time.Nanosecond),
		time.Minute,
	); !errors.Is(err, domain.ErrNoOperation) {
		t.Fatalf("early retry claim error = %v", err)
	}
	retry, err := repository.ClaimNextExpiredLease(
		context.Background(),
		"reaper-two",
		retryAt,
		time.Minute,
	)
	if err != nil || retry.ReaperAttempt != 1 || retry.ReaperClaimCount != 2 {
		t.Fatalf("retry claim = %#v, %v", retry, err)
	}
}
