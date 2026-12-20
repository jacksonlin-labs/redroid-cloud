package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/inventory"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/observation"
)

func TestMigrateCreatesInitialSchemaAndIsIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "controller.db")
	db, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer db.Close()

	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("second Migrate() error = %v", err)
	}

	for _, table := range []string{
		"instances",
		"operations",
		"audit_events",
		"inventory_runs",
		"inventory_containers",
		"reconcile_findings",
		"images",
		"resource_profiles",
		"proxy_profiles",
		"allocations",
		"quarantines",
		"instance_leases",
		"device_profiles",
		"instance_identities",
		"schema_migrations",
	} {
		var count int
		err := db.QueryRow(
			"SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
			table,
		).Scan(&count)
		if err != nil {
			t.Fatalf("query table %s: %v", table, err)
		}
		if count != 1 {
			t.Fatalf("table %s count = %d", table, count)
		}
	}

	var journalMode string
	if err := db.QueryRow("PRAGMA journal_mode").Scan(&journalMode); err != nil {
		t.Fatalf("PRAGMA journal_mode: %v", err)
	}
	if journalMode != "wal" {
		t.Fatalf("journal_mode = %q", journalMode)
	}
	var presetCount int
	if err := db.QueryRow(`
		SELECT COUNT(*) FROM resource_profiles
		WHERE id IN ('small-phone', 'medium-phone', 'pixel-10', 'pixel-10-pro', 'pixel-fold')
	`).Scan(&presetCount); err != nil {
		t.Fatalf("count hardware presets: %v", err)
	}
	if presetCount != 5 {
		t.Fatalf("hardware preset count = %d", presetCount)
	}
	rows, err := db.Query("PRAGMA table_info(operations)")
	if err != nil {
		t.Fatalf("PRAGMA table_info(operations): %v", err)
	}
	defer rows.Close()
	columns := make(map[string]bool)
	for rows.Next() {
		var sequence int
		var name string
		var dataType string
		var notNull int
		var defaultValue any
		var primaryKey int
		if err := rows.Scan(
			&sequence,
			&name,
			&dataType,
			&notNull,
			&defaultValue,
			&primaryKey,
		); err != nil {
			t.Fatalf("scan operations column: %v", err)
		}
		columns[name] = true
	}
	for _, name := range []string{
		"request_json",
		"step_index",
		"max_attempts",
		"lease_owner",
		"lease_until",
		"cancel_requested",
		"claim_count",
	} {
		if !columns[name] {
			t.Fatalf("operations column %s is missing", name)
		}
	}

	rows, err = db.Query("PRAGMA table_info(instances)")
	if err != nil {
		t.Fatalf("PRAGMA table_info(instances): %v", err)
	}
	defer rows.Close()
	instanceColumns := make(map[string]bool)
	for rows.Next() {
		var sequence int
		var name string
		var dataType string
		var notNull int
		var defaultValue any
		var primaryKey int
		if err := rows.Scan(
			&sequence,
			&name,
			&dataType,
			&notNull,
			&defaultValue,
			&primaryKey,
		); err != nil {
			t.Fatalf("scan instances column: %v", err)
		}
		instanceColumns[name] = true
	}
	if !instanceColumns["publish"] {
		t.Fatal("instances column publish is missing")
	}
	if !instanceColumns["display_name"] {
		t.Fatal("instances column display_name is missing")
	}

	rows, err = db.Query("PRAGMA table_info(allocations)")
	if err != nil {
		t.Fatalf("PRAGMA table_info(allocations): %v", err)
	}
	defer rows.Close()
	allocationColumns := make(map[string]bool)
	for rows.Next() {
		var sequence int
		var name string
		var dataType string
		var notNull int
		var defaultValue any
		var primaryKey int
		if err := rows.Scan(
			&sequence,
			&name,
			&dataType,
			&notNull,
			&defaultValue,
			&primaryKey,
		); err != nil {
			t.Fatalf("scan allocations column: %v", err)
		}
		allocationColumns[name] = true
	}
	for _, name := range []string{"adb_released_at", "project_released_at"} {
		if !allocationColumns[name] {
			t.Fatalf("allocations column %s is missing", name)
		}
	}

	rows, err = db.Query("PRAGMA table_info(quarantines)")
	if err != nil {
		t.Fatalf("PRAGMA table_info(quarantines): %v", err)
	}
	defer rows.Close()
	quarantineColumns := make(map[string]bool)
	for rows.Next() {
		var sequence int
		var name string
		var dataType string
		var notNull int
		var defaultValue any
		var primaryKey int
		if err := rows.Scan(
			&sequence,
			&name,
			&dataType,
			&notNull,
			&defaultValue,
			&primaryKey,
		); err != nil {
			t.Fatalf("scan quarantines column: %v", err)
		}
		quarantineColumns[name] = true
	}
	for _, name := range []string{
		"cleanup_attempt",
		"cleanup_max_attempts",
		"cleanup_next_attempt_at",
		"cleanup_lease_owner",
		"cleanup_lease_until",
		"cleanup_claim_count",
	} {
		if !quarantineColumns[name] {
			t.Fatalf("quarantines column %s is missing", name)
		}
	}
}

func TestQuarantineMigrationPreservesExistingAllocationAsActive(t *testing.T) {
	db := mustOpen(t, filepath.Join(t.TempDir(), "upgrade.db"))
	if _, err := db.Exec(`
		CREATE TABLE schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at TEXT NOT NULL
		)
	`); err != nil {
		t.Fatalf("create schema migrations: %v", err)
	}
	for _, name := range []string{
		"001_initial.sql",
		"002_observations.sql",
		"003_catalog_allocations.sql",
		"004_operation_worker.sql",
	} {
		body, err := migrations.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatalf("read migration %s: %v", name, err)
		}
		if err := applyMigration(context.Background(), db, name, string(body)); err != nil {
			t.Fatalf("apply migration %s: %v", name, err)
		}
	}
	now := time.Now().UTC().Format(timeLayout)
	if _, err := db.Exec(`
		INSERT INTO instances(
			id, logical_serial, desired_state, observed_state,
			health_state, publication_state, created_at, updated_at
		) VALUES (
			'ins-upgrade', 'rd-upgrade', 'running', 'requested',
			'unknown', 'unpublished', ?, ?
		)
	`, now, now); err != nil {
		t.Fatalf("insert upgrade instance: %v", err)
	}
	if _, err := db.Exec(`
		INSERT INTO allocations(
			instance_id, adb_port, data_path, project_id, reserved_at
		) VALUES (
			'ins-upgrade', 56000,
			'/srv/redroid/instances/ins-upgrade/data',
			20000, ?
		)
	`, now); err != nil {
		t.Fatalf("insert old allocation: %v", err)
	}
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("Migrate() from 004 error = %v", err)
	}
	var adbReleased any
	var projectReleased any
	var released any
	if err := db.QueryRow(`
		SELECT adb_released_at, project_released_at, released_at
		FROM allocations WHERE instance_id = 'ins-upgrade'
	`).Scan(&adbReleased, &projectReleased, &released); err != nil {
		t.Fatalf("load upgraded allocation: %v", err)
	}
	if adbReleased != nil || projectReleased != nil || released != nil {
		t.Fatalf(
			"active allocation was released: adb=%v project=%v all=%v",
			adbReleased,
			projectReleased,
			released,
		)
	}
}

func TestReserveCreateIsIdempotentAndRejectsChangedRequest(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	input := reservationInput("one", 56000, 56009, 20000, 20009)

	first, err := repository.ReserveCreate(context.Background(), input)
	if err != nil {
		t.Fatalf("first ReserveCreate() error = %v", err)
	}
	retry := input
	retry.InstanceID = "ins-retry-must-not-be-used"
	retry.OperationID = "op-retry-must-not-be-used"
	retry.LogicalSerial = "rd-retry-must-not-be-used"
	second, err := repository.ReserveCreate(context.Background(), retry)
	if err != nil {
		t.Fatalf("idempotent ReserveCreate() error = %v", err)
	}
	if !second.Reused {
		t.Fatal("idempotent reservation was not marked reused")
	}
	if first.InstanceID != second.InstanceID ||
		first.OperationID != second.OperationID ||
		first.ADBPort != second.ADBPort ||
		first.ProjectID != second.ProjectID {
		t.Fatalf("idempotent result changed: first=%#v second=%#v", first, second)
	}

	changed := retry
	changed.RequestHash = "different-hash"
	if _, err := repository.ReserveCreate(
		context.Background(),
		changed,
	); !errors.Is(err, domain.ErrIdempotencyConflict) {
		t.Fatalf("changed request error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE operations SET operation_type = 'stop' WHERE id = ?",
		first.OperationID,
	); err != nil {
		t.Fatalf("change operation type: %v", err)
	}
	if _, err := repository.ReserveCreate(
		context.Background(),
		retry,
	); !errors.Is(err, domain.ErrIdempotencyConflict) {
		t.Fatalf("cross-operation idempotency error = %v", err)
	}
	for table, expected := range map[string]int{
		"instances":    1,
		"allocations":  1,
		"operations":   1,
		"audit_events": 1,
	} {
		if countRows(t, db, table) != expected {
			t.Fatalf("%s row count changed", table)
		}
	}
}

func TestReserveCreatePersistsRequestedDisplayName(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	input := reservationInput("named", 56000, 56009, 20000, 20009)
	input.Spec.DisplayName = "Android 14镜像-Pixel 10 Pro"

	reservation, err := repository.ReserveCreate(context.Background(), input)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if reservation.DisplayName != input.Spec.DisplayName {
		t.Fatalf("display name = %q, want %q", reservation.DisplayName, input.Spec.DisplayName)
	}
}

func TestReserveCreateCanCommitLeaseAtomically(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	input := reservationInput("atomic-lease", 56000, 56000, 20000, 20000)
	input.Lease = &domain.LeaseInput{
		InstanceID:    input.InstanceID,
		ExpiresAt:     input.CreatedAt.Add(2 * time.Hour),
		MaxExpiresAt:  input.CreatedAt.Add(24 * time.Hour),
		ReclaimPolicy: domain.ReclaimResetThenStop,
		CreatedAt:     input.CreatedAt,
	}
	if _, err := repository.ReserveCreate(
		context.Background(),
		input,
	); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	var leases int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM instance_leases WHERE instance_id = ?",
		input.InstanceID,
	).Scan(&leases); err != nil {
		t.Fatalf("count atomic lease: %v", err)
	}
	if leases != 1 || countRows(t, db, "audit_events") != 2 {
		t.Fatalf(
			"leases=%d audits=%d",
			leases,
			countRows(t, db, "audit_events"),
		)
	}
}

func TestReserveCreateRollsBackWhenCatalogIsNotApproved(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	input := reservationInput("missing-catalog", 56000, 56009, 20000, 20009)
	input.Spec.ImageID = "does-not-exist"

	if _, err := repository.ReserveCreate(
		context.Background(),
		input,
	); !errors.Is(err, domain.ErrCatalogNotApproved) {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	for _, table := range []string{"instances", "allocations", "operations", "audit_events"} {
		if count := countRows(t, db, table); count != 0 {
			t.Fatalf("%s count = %d after rollback", table, count)
		}
	}
}

func TestConcurrentReservationsAllocateUniqueResources(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	const reservations = 10

	results := make(chan domain.Reservation, reservations)
	errs := make(chan error, reservations)
	var workers sync.WaitGroup
	for index := 0; index < reservations; index++ {
		workers.Add(1)
		go func(index int) {
			defer workers.Done()
			result, err := repository.ReserveCreate(
				context.Background(),
				reservationInput(
					fmt.Sprintf("concurrent-%d", index),
					56000,
					56000+reservations-1,
					20000,
					20000+reservations-1,
				),
			)
			if err != nil {
				errs <- err
				return
			}
			results <- result
		}(index)
	}
	workers.Wait()
	close(results)
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent ReserveCreate() error = %v", err)
	}
	ports := make(map[int]struct{})
	projects := make(map[int]struct{})
	paths := make(map[string]struct{})
	for result := range results {
		ports[result.ADBPort] = struct{}{}
		projects[result.ProjectID] = struct{}{}
		paths[result.DataPath] = struct{}{}
	}
	if len(ports) != reservations ||
		len(projects) != reservations ||
		len(paths) != reservations {
		t.Fatalf(
			"unique ports=%d projects=%d paths=%d",
			len(ports),
			len(projects),
			len(paths),
		)
	}
}

func TestReserveCreateReportsPoolExhaustionWithoutPartialRows(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	if _, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("first", 56000, 56000, 20000, 20000),
	); err != nil {
		t.Fatalf("first ReserveCreate() error = %v", err)
	}
	if _, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("second", 56000, 56000, 20000, 20000),
	); !errors.Is(err, domain.ErrCapacityExhausted) {
		t.Fatalf("second ReserveCreate() error = %v", err)
	}
	if count := countRows(t, db, "instances"); count != 1 {
		t.Fatalf("instances count = %d", count)
	}
}

func TestRepositoryPersistsObservationAndPrunesHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "controller.db")
	db, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer db.Close()
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}
	repository := NewRepository(db)
	report := observation.Report{
		ReconciledAt: time.Now().UTC(),
		Inventory: inventory.Report{
			GeneratedAt:   time.Now().UTC(),
			DockerVersion: "29.2.1",
			DockerAPI:     "1.53",
			Counts:        inventory.Counts{Total: 1, Managed: 1},
			Containers: []inventory.ContainerView{{
				ID:             "container-1",
				Name:           "redroid-managed",
				Classification: "managed",
				IdentityLabels: map[string]string{
					"io.redroid-controller.instance-id": "instance-1",
				},
			}},
		},
		Findings: []observation.Finding{{
			Kind:        "orphan-managed-container",
			Severity:    "error",
			InstanceID:  "instance-1",
			ContainerID: "container-1",
			Detail:      "test finding",
		}},
	}
	for index := 0; index < 3; index++ {
		if _, err := repository.SaveObservation(context.Background(), report, 2); err != nil {
			t.Fatalf("SaveObservation() error = %v", err)
		}
	}
	for table, expected := range map[string]int{
		"inventory_runs":       2,
		"inventory_containers": 2,
		"reconcile_findings":   2,
	} {
		var count int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if count != expected {
			t.Fatalf("%s count = %d, want %d", table, count, expected)
		}
	}
}

func TestBackupCreatesVerifiedConsistentDatabase(t *testing.T) {
	directory := t.TempDir()
	source := filepath.Join(directory, "controller.db")
	destination := filepath.Join(directory, "backup", "controller.db")
	db, err := Open(source)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}
	if err := Backup(context.Background(), db, destination); err != nil {
		t.Fatalf("Backup() error = %v", err)
	}
	db.Close()

	if err := Verify(context.Background(), destination); err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	if info, err := os.Stat(destination); err != nil || info.Size() == 0 {
		t.Fatalf("backup stat = %#v, %v", info, err)
	} else if info.Mode().Perm() != 0o640 {
		t.Fatalf("backup mode = %o", info.Mode().Perm())
	}
	if err := Backup(context.Background(), mustOpen(t, source), destination); err == nil {
		t.Fatal("Backup() overwrote existing destination")
	}

	restored := filepath.Join(directory, "restore", "controller.db")
	if err := Restore(context.Background(), destination, restored); err != nil {
		t.Fatalf("Restore() error = %v", err)
	}
	if err := Verify(context.Background(), restored); err != nil {
		t.Fatalf("verify restored database: %v", err)
	}
	if err := Restore(context.Background(), destination, restored); err == nil {
		t.Fatal("Restore() overwrote existing destination")
	}
}

func mustOpen(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func migratedDatabase(t *testing.T) *sql.DB {
	t.Helper()
	db := mustOpen(t, filepath.Join(t.TempDir(), "controller.db"))
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}
	return db
}

func seedApprovedCatalog(t *testing.T, db *sql.DB) {
	t.Helper()
	now := time.Now().UTC().Format(timeLayout)
	if _, err := db.Exec(`
		INSERT INTO images(
			id, android_release, api_level, image_digest, architecture,
			boot_profile_json, status, created_at, updated_at
		) VALUES (
			'android-14',
			'14',
			34,
			'redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
			'amd64',
			'{"width":1080,"height":1920,"dpi":420,"fps":60,"gpuMode":"guest"}',
			'approved',
			?,
			?
		)
	`, now, now); err != nil {
		t.Fatalf("insert image: %v", err)
	}
	if _, err := db.Exec(`
		INSERT INTO resource_profiles(
			id, cpu_millicores, memory_bytes, memory_swap_bytes,
			pids_limit, disk_bytes, inode_limit, boot_profile_json,
			status, created_at, updated_at
		) VALUES ('standard', 2000, 2147483648, 2147483648, 4096,
		          10737418240, 1000000,
		          '{"width":1080,"height":2400,"dpi":420,"fps":60,"gpuMode":"guest"}',
		          'approved', ?, ?)
	`, now, now); err != nil {
		t.Fatalf("insert resource profile: %v", err)
	}
	if _, err := db.Exec(`
		INSERT INTO proxy_profiles(
			id, mode, config_json, status, created_at, updated_at
		) VALUES ('none', 'none', '{}', 'approved', ?, ?)
	`, now, now); err != nil {
		t.Fatalf("insert proxy profile: %v", err)
	}
}

func reservationInput(
	suffix string,
	portMin int,
	portMax int,
	projectMin int,
	projectMax int,
) domain.ReservationInput {
	return domain.ReservationInput{
		IdempotencyKey: "request-" + suffix,
		RequestHash:    "hash-" + suffix,
		InstanceID:     "ins-" + suffix,
		OperationID:    "op-" + suffix,
		LogicalSerial:  "rd-" + suffix,
		Spec: domain.CreateSpec{
			ImageID:           "android-14",
			ResourceProfileID: "standard",
			ProxyProfileID:    "none",
		},
		Policy: domain.AllocationPolicy{
			ADBPortMin:   portMin,
			ADBPortMax:   portMax,
			ProjectIDMin: projectMin,
			ProjectIDMax: projectMax,
			DataRoot:     "/srv/redroid/instances",
			Network: domain.InstanceNetworkPolicy{
				Name:    "redroid-net",
				Subnet:  "172.20.0.0/16",
				Gateway: "172.20.0.1",
				HostMin: 2,
				HostMax: 254,
			},
		},
		CreatedAt: time.Now().UTC(),
	}
}

func countRows(t *testing.T, db *sql.DB, table string) int {
	t.Helper()
	allowed := map[string]bool{
		"instances":        true,
		"allocations":      true,
		"quarantines":      true,
		"operations":       true,
		"audit_events":     true,
		"image_id_renames": true,
	}
	if !allowed[table] {
		t.Fatalf("unsupported table %q", table)
	}
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return count
}

// Two instances sharing an address would make the proxy router's routing key
// ambiguous, which is exactly the cross-wiring static allocation prevents.
func TestReserveCreateAllocatesDistinctContainerAddresses(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)

	first, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("one", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("first ReserveCreate() error = %v", err)
	}
	second, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("two", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("second ReserveCreate() error = %v", err)
	}
	if first.ContainerIP == "" || second.ContainerIP == "" {
		t.Fatalf("addresses = %q, %q", first.ContainerIP, second.ContainerIP)
	}
	if first.ContainerIP == second.ContainerIP {
		t.Fatalf("both instances got %s", first.ContainerIP)
	}
	if first.ContainerIP != "172.20.0.2" || second.ContainerIP != "172.20.0.3" {
		t.Fatalf("addresses = %q, %q", first.ContainerIP, second.ContainerIP)
	}
}

// Freeing the address at the same moment as the ADB port would let the next
// instance take it while the router was still routing the old instance's
// traffic. It stays held until the router config no longer names it.
func TestContainerAddressSurvivesTheRestOfTheAllocationRelease(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)

	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("one", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	now := time.Now().UTC().Format(timeLayout)
	if _, err := db.Exec(`
		UPDATE allocations
		SET adb_released_at = ?, project_released_at = ?, released_at = ?
		WHERE instance_id = ?
	`, now, now, now, reservation.InstanceID); err != nil {
		t.Fatalf("release allocation: %v", err)
	}

	next, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("two", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("second ReserveCreate() error = %v", err)
	}
	if next.ContainerIP == reservation.ContainerIP {
		t.Fatalf("%s was handed out again before the router forgot it", next.ContainerIP)
	}

	released, err := repository.ReleaseRetiredContainerIPs(
		context.Background(),
		time.Now().UTC(),
	)
	if err != nil {
		t.Fatalf("ReleaseRetiredContainerIPs() error = %v", err)
	}
	if released != 1 {
		t.Fatalf("released = %d", released)
	}
	third, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("three", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("third ReserveCreate() error = %v", err)
	}
	if third.ContainerIP != reservation.ContainerIP {
		t.Fatalf("released address was not reused: %q", third.ContainerIP)
	}
}

// A released instance must drop out of the projection immediately, or the
// router would keep a live rule for an address about to change hands.
func TestProxyRouterStateOnlyProjectsLiveInstances(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)

	live, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("one", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	retired, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("two", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("second ReserveCreate() error = %v", err)
	}
	now := time.Now().UTC().Format(timeLayout)
	if _, err := db.Exec(`
		UPDATE allocations
		SET adb_released_at = ?, project_released_at = ?, released_at = ?
		WHERE instance_id = ?
	`, now, now, now, retired.InstanceID); err != nil {
		t.Fatalf("release allocation: %v", err)
	}

	state, err := repository.LoadProxyRouterState(context.Background())
	if err != nil {
		t.Fatalf("LoadProxyRouterState() error = %v", err)
	}
	if len(state.Assignments) != 1 ||
		state.Assignments[0].InstanceID != live.InstanceID ||
		state.Assignments[0].ContainerIP != live.ContainerIP {
		t.Fatalf("assignments = %#v", state.Assignments)
	}
	if len(state.Profiles) != 1 || state.Profiles[0].ID != "none" {
		t.Fatalf("profiles = %#v", state.Profiles)
	}
}

// The socks5 migration rebuilds proxy_profiles, which instances reference, so it
// runs with foreign keys disabled. Enforcement has to come back on afterwards -
// a migration that silently left it off would let dangling references
// accumulate in every later write.
func TestMigrationRebuildRestoresForeignKeyEnforcement(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)

	var ddl string
	if err := db.QueryRow(`
		SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'proxy_profiles'
	`).Scan(&ddl); err != nil {
		t.Fatalf("read proxy_profiles schema: %v", err)
	}
	if !strings.Contains(ddl, "'socks5'") || strings.Contains(ddl, "'pac'") {
		t.Fatalf("proxy_profiles mode constraint = %q", ddl)
	}

	now := time.Now().UTC().Format(timeLayout)
	if _, err := db.Exec(`
		INSERT INTO proxy_profiles(
			id, mode, config_json, status, created_at, updated_at
		) VALUES ('hk-socks', 'socks5', '{"host":"10.0.0.1","port":1080}',
		          'approved', ?, ?)
	`, now, now); err != nil {
		t.Fatalf("socks5 profile rejected: %v", err)
	}
	if _, err := db.Exec(`
		INSERT INTO proxy_profiles(
			id, mode, config_json, status, created_at, updated_at
		) VALUES ('legacy-pac', 'pac', '{}', 'approved', ?, ?)
	`, now, now); err == nil {
		t.Fatal("pac profile still accepted after the migration")
	}

	if _, err := db.Exec(`
		INSERT INTO instances(
			id, logical_serial, desired_state, observed_state, health_state,
			publication_state, image_id, resource_profile_id, proxy_profile_id,
			created_at, updated_at
		) VALUES ('ins-dangling', 'rd-dangling', 'running', 'requested',
		          'unknown', 'unpublished', 'android-14', 'standard',
		          'no-such-profile', ?, ?)
	`, now, now); err == nil {
		t.Fatal("foreign keys are still disabled after the migration pass")
	}
}
