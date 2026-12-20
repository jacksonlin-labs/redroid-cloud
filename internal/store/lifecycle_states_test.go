package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestApplyInstanceMarkerConvergesCreateStateAndGatesPublication(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "state-create", true)
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	operation := domain.ClaimedOperation{
		ID:         reservation.OperationID,
		InstanceID: reservation.InstanceID,
		Type:       domain.OperationCreate,
		Step:       domain.StepMarkAvailable,
	}
	if err := repository.ApplyInstanceMarker(
		context.Background(),
		operation,
		now,
	); !errors.Is(err, domain.ErrPublicationNotConverged) {
		t.Fatalf("unpublished ApplyInstanceMarker() error = %v", err)
	}
	if err := repository.SetPublicationState(
		context.Background(),
		reservation.InstanceID,
		domain.PublicationPublished,
		now,
	); err != nil {
		t.Fatalf("SetPublicationState() error = %v", err)
	}
	if err := repository.ApplyInstanceMarker(
		context.Background(),
		operation,
		now,
	); err != nil {
		t.Fatalf("ApplyInstanceMarker() error = %v", err)
	}
	var observed string
	var desired string
	var health string
	if err := db.QueryRow(`
		SELECT observed_state, desired_state, health_state
		FROM instances WHERE id = ?
	`, reservation.InstanceID).Scan(&observed, &desired, &health); err != nil {
		t.Fatalf("load marked instance: %v", err)
	}
	if observed != string(domain.StateAvailable) ||
		desired != string(domain.DesiredRunning) ||
		health != string(domain.HealthHealthy) {
		t.Fatalf(
			"observed=%q desired=%q health=%q",
			observed,
			desired,
			health,
		)
	}
}

func TestApplyInstanceMarkerRequiresUnpublishBeforeStop(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "state-stop", true)
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	if _, err := db.Exec(`
		UPDATE instances
		SET observed_state = 'available',
		    health_state = 'healthy',
		    publication_state = 'published'
		WHERE id = ?
	`, reservation.InstanceID); err != nil {
		t.Fatalf("seed available instance: %v", err)
	}
	drain := domain.ClaimedOperation{
		ID:         "op-stop",
		InstanceID: reservation.InstanceID,
		Type:       domain.OperationStop,
		Step:       domain.StepMarkDraining,
	}
	if err := repository.ApplyInstanceMarker(
		context.Background(),
		drain,
		now,
	); err != nil {
		t.Fatalf("mark draining error = %v", err)
	}
	stopped := drain
	stopped.Step = domain.StepMarkStopped
	if err := repository.ApplyInstanceMarker(
		context.Background(),
		stopped,
		now,
	); !errors.Is(err, domain.ErrPublicationNotConverged) {
		t.Fatalf("published mark stopped error = %v", err)
	}
	if err := repository.SetPublicationState(
		context.Background(),
		reservation.InstanceID,
		domain.PublicationUnpublished,
		now,
	); err != nil {
		t.Fatalf("unpublish state error = %v", err)
	}
	if err := repository.ApplyInstanceMarker(
		context.Background(),
		stopped,
		now,
	); err != nil {
		t.Fatalf("mark stopped error = %v", err)
	}
}

func TestReclaimMarkerCompletesLease(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "state-reclaim", false)
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	if _, err := db.Exec(`
		UPDATE instances SET observed_state = 'resetting' WHERE id = ?;
		INSERT INTO instance_leases(
			instance_id, expires_at, max_expires_at,
			reclaim_policy, status, created_at, updated_at
		) VALUES (?, ?, ?, 'reset_then_stop', 'reclaiming', ?, ?)
	`,
		reservation.InstanceID,
		reservation.InstanceID,
		now.Add(-time.Hour).Format(timeLayout),
		now.Add(time.Hour).Format(timeLayout),
		now.Add(-2*time.Hour).Format(timeLayout),
		now.Format(timeLayout),
	); err != nil {
		t.Fatalf("seed reclaim state: %v", err)
	}
	if err := repository.ApplyInstanceMarker(
		context.Background(),
		domain.ClaimedOperation{
			ID:         "op-reclaim",
			InstanceID: reservation.InstanceID,
			Type:       domain.OperationReclaim,
			Step:       domain.StepMarkStopped,
		},
		now,
	); err != nil {
		t.Fatalf("ApplyInstanceMarker() error = %v", err)
	}
	var status string
	if err := db.QueryRow(`
		SELECT status FROM instance_leases WHERE instance_id = ?
	`, reservation.InstanceID).Scan(&status); err != nil {
		t.Fatalf("load reclaimed lease: %v", err)
	}
	if status != string(domain.LeaseReclaimed) {
		t.Fatalf("lease status = %q", status)
	}
}

func TestDeleteMarkerTerminatesActiveLease(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "state-delete-lease", false)
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	if err := repository.CreateLease(
		context.Background(),
		leaseInput(reservation.InstanceID, now),
	); err != nil {
		t.Fatalf("CreateLease() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE instances SET observed_state = 'deleting' WHERE id = ?",
		reservation.InstanceID,
	); err != nil {
		t.Fatalf("seed deleting instance: %v", err)
	}
	if err := repository.ApplyInstanceMarker(
		context.Background(),
		domain.ClaimedOperation{
			ID:         "op-delete",
			InstanceID: reservation.InstanceID,
			Type:       domain.OperationDelete,
			Step:       domain.StepMarkDeleted,
		},
		now,
	); err != nil {
		t.Fatalf("ApplyInstanceMarker() error = %v", err)
	}
	var status string
	if err := db.QueryRow(
		"SELECT status FROM instance_leases WHERE instance_id = ?",
		reservation.InstanceID,
	).Scan(&status); err != nil {
		t.Fatalf("load deleted lease: %v", err)
	}
	if status != string(domain.LeaseReclaimed) {
		t.Fatalf("lease status = %q", status)
	}
}

func TestMarkerTransitionsRecoverStoppedAndErrorStates(t *testing.T) {
	path, desired, _, err := markerTransition(
		domain.OperationStop,
		domain.StepMarkDraining,
		domain.StateStopped,
		domain.DesiredRunning,
	)
	if err != nil ||
		len(path) != 1 ||
		path[0] != domain.StateStopped ||
		desired != domain.DesiredStopped {
		t.Fatalf("stopped transition path=%v desired=%s error=%v", path, desired, err)
	}
	path, desired, _, err = markerTransition(
		domain.OperationStop,
		domain.StepMarkDraining,
		domain.StateError,
		domain.DesiredRunning,
	)
	if err != nil ||
		len(path) != 2 ||
		path[1] != domain.StateStopping ||
		desired != domain.DesiredStopped {
		t.Fatalf("error stop path=%v desired=%s error=%v", path, desired, err)
	}
	path, _, _, err = markerTransition(
		domain.OperationStart,
		domain.StepMarkAvailable,
		domain.StateError,
		domain.DesiredRunning,
	)
	if err != nil ||
		path[0] != domain.StateError ||
		path[len(path)-1] != domain.StateAvailable {
		t.Fatalf("error start path=%v error=%v", path, err)
	}
}
