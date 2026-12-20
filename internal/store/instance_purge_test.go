package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// markDeleted puts a reserved instance where a finished delete leaves it.
func markDeleted(t *testing.T, repository *Repository, reservation domain.Reservation) {
	t.Helper()
	for _, statement := range []string{
		"UPDATE instances SET observed_state = 'deleted', desired_state = 'deleted' WHERE id = ?",
		"UPDATE operations SET status = 'succeeded' WHERE instance_id = ?",
	} {
		if _, err := repository.db.Exec(statement, reservation.InstanceID); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
}

// The reason purging exists: a deleted instance's row pins its catalog image,
// so the image cannot be deleted until the row is gone.
func TestPurgeInstanceReleasesTheCatalogImage(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	ctx := context.Background()
	now := time.Now().UTC()
	reservation := reserveOperationForQuarantine(
		t, repository, domain.OperationCreate, "purge", 20000, 20009,
	)
	markDeleted(t, repository, reservation)
	if err := repository.DeleteImage(ctx, "android-14", now); !errors.Is(
		err, domain.ErrCatalogInUse,
	) {
		t.Fatalf("DeleteImage() before purge error = %v", err)
	}

	if err := repository.PurgeInstance(ctx, reservation.InstanceID, now); err != nil {
		t.Fatalf("PurgeInstance() error = %v", err)
	}
	if count := countRows(t, db, "instances"); count != 0 {
		t.Fatalf("instances = %d", count)
	}
	if count := countRows(t, db, "operations"); count != 0 {
		t.Fatalf("operations = %d", count)
	}
	var audits int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM audit_events WHERE action = 'instance.purged' AND target_id = ?",
		reservation.InstanceID,
	).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("purge audit = %d, %v", audits, err)
	}
	if err := repository.DeleteImage(ctx, "android-14", now); err != nil {
		t.Fatalf("DeleteImage() after purge error = %v", err)
	}
	if _, err := repository.GetInstance(ctx, reservation.InstanceID); err == nil {
		t.Fatal("purged instance is still readable")
	}
}

func TestPurgeInstanceRefusesAnythingNotFullyGone(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	ctx := context.Background()
	now := time.Now().UTC()

	live := reserveOperationForQuarantine(
		t, repository, domain.OperationCreate, "live", 20000, 20009,
	)
	if err := repository.PurgeInstance(ctx, live.InstanceID, now); !errors.Is(
		err, domain.ErrInstanceState,
	) {
		t.Fatalf("live instance: %v", err)
	}

	inFlight := reserveOperationForQuarantine(
		t, repository, domain.OperationCreate, "flight", 20000, 20009,
	)
	markDeleted(t, repository, inFlight)
	if _, err := db.Exec(
		"UPDATE operations SET status = 'running' WHERE instance_id = ?",
		inFlight.InstanceID,
	); err != nil {
		t.Fatal(err)
	}
	if err := repository.PurgeInstance(ctx, inFlight.InstanceID, now); !errors.Is(
		err, domain.ErrInstanceBusy,
	) {
		t.Fatalf("in-flight operation: %v", err)
	}

	quarantined := reserveOperationForQuarantine(
		t, repository, domain.OperationDelete, "quarantined", 20000, 20009,
	)
	if _, err := repository.ReserveQuarantine(
		ctx, quarantineInput(quarantined, now),
	); err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	markDeleted(t, repository, quarantined)
	if err := repository.PurgeInstance(ctx, quarantined.InstanceID, now); !errors.Is(
		err, domain.ErrCleanupPending,
	) {
		t.Fatalf("uncleaned quarantine: %v", err)
	}
	if _, err := db.Exec(
		"UPDATE quarantines SET status = 'cleaned' WHERE instance_id = ?",
		quarantined.InstanceID,
	); err != nil {
		t.Fatal(err)
	}
	if err := repository.PurgeInstance(ctx, quarantined.InstanceID, now); err != nil {
		t.Fatalf("after cleanup: %v", err)
	}
	if count := countRows(t, db, "quarantines"); count != 0 {
		t.Fatalf("quarantines = %d", count)
	}

	if err := repository.PurgeInstance(ctx, "ins-missing", now); !errors.Is(
		err, domain.ErrExecutionSpecNotFound,
	) {
		t.Fatalf("missing instance: %v", err)
	}
}

// Legacy ids named after their content get opaque ids, and every instance
// reference follows. The old id is kept in image_id_renames.
func TestMigrationGivesLegacyImagesOpaqueIDs(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("legacy", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	now := time.Now().UTC().Format(timeLayout)
	if _, err := db.Exec(`
		INSERT INTO images(
			id, android_release, api_level, image_digest, architecture,
			boot_profile_json, status, created_at, updated_at
		) VALUES (
			'image-3f0c1a52-0000-4000-8000-000000000000', '15', 35,
			'redroid/redroid@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
			'amd64', '{}', 'approved', ?, ?
		)
	`, now, now); err != nil {
		t.Fatal(err)
	}
	// Replay 024 as if the database predated it.
	for _, statement := range []string{
		"DROP TABLE image_id_renames",
		"DELETE FROM schema_migrations WHERE version = '024_image_catalog_ids.sql'",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}

	var newID string
	if err := db.QueryRow(
		"SELECT new_id FROM image_id_renames WHERE old_id = 'android-14'",
	).Scan(&newID); err != nil {
		t.Fatalf("rename row: %v", err)
	}
	if !domain.ValidIdentifier(newID) || len(newID) != len("image-")+36 ||
		newID[:6] != "image-" {
		t.Fatalf("new id = %q", newID)
	}
	var instanceImage string
	if err := db.QueryRow(
		"SELECT image_id FROM instances WHERE id = ?", reservation.InstanceID,
	).Scan(&instanceImage); err != nil || instanceImage != newID {
		t.Fatalf("instance image = %q, %v", instanceImage, err)
	}
	if count := countRows(t, db, "image_id_renames"); count != 1 {
		t.Fatalf("an already opaque id was renamed: %d rows", count)
	}
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(), reservation.InstanceID,
	)
	if err != nil || spec.ImageID != newID {
		t.Fatalf("execution spec = %#v, %v", spec.ImageID, err)
	}
}
