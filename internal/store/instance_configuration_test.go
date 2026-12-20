package store

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func reconfigureInput(
	instanceID string,
	suffix string,
	patch domain.InstanceConfigurationPatch,
) domain.ReconfigureInput {
	return domain.ReconfigureInput{
		InstanceID:     instanceID,
		IdempotencyKey: "config-" + suffix,
		RequestHash:    "hash-" + suffix,
		OperationID:    "op-rc-" + suffix,
		Patch:          patch,
		RequestedAt:    time.Date(2026, time.August, 20, 9, 0, 0, 0, time.UTC),
	}
}

// settleOperations closes the create operation the reservation queued, the way
// a finished worker run would, so the instance is idle again.
func settleOperations(t *testing.T, db *sql.DB, instanceID string) {
	t.Helper()
	if _, err := db.Exec(`
		UPDATE operations SET status = 'succeeded'
		WHERE instance_id = ? AND status IN ('queued', 'running', 'retry')
	`, instanceID); err != nil {
		t.Fatalf("settle operations: %v", err)
	}
}

func markAvailable(t *testing.T, db *sql.DB, instanceID string, published bool) {
	t.Helper()
	settleOperations(t, db, instanceID)
	publication := "unpublished"
	if published {
		publication = "published"
	}
	if _, err := db.Exec(`
		UPDATE instances
		SET observed_state = 'available',
		    desired_state = 'running',
		    health_state = 'healthy',
		    publication_state = ?
		WHERE id = ?
	`, publication, instanceID); err != nil {
		t.Fatalf("seed available instance: %v", err)
	}
}

func markStopped(t *testing.T, db *sql.DB, instanceID string) {
	t.Helper()
	settleOperations(t, db, instanceID)
	if _, err := db.Exec(`
		UPDATE instances
		SET observed_state = 'stopped',
		    desired_state = 'stopped',
		    publication_state = 'unpublished'
		WHERE id = ?
	`, instanceID); err != nil {
		t.Fatalf("seed stopped instance: %v", err)
	}
}

func int64Pointer(value int64) *int64 { return &value }

func TestReconfigureRaisesMemoryAndQueuesAContainerRecreate(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-memory", true)
	markAvailable(t, db, reservation.InstanceID, true)

	result, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(reservation.InstanceID, "memory", domain.InstanceConfigurationPatch{
			MemoryBytes: int64Pointer(6 << 30),
		}),
	)
	if err != nil {
		t.Fatalf("ReconfigureInstance() error = %v", err)
	}
	if result.Configuration.Hardware.MemoryBytes != 6<<30 {
		t.Fatalf("memory = %d", result.Configuration.Hardware.MemoryBytes)
	}
	if !result.Change.Runtime || result.Change.Quota || result.Change.Publication {
		t.Fatalf("change = %+v", result.Change)
	}
	if result.Operation == nil ||
		result.Operation.Type != domain.OperationReconfigure {
		t.Fatalf("operation = %+v", result.Operation)
	}

	// The execution spec is what actually builds the container, so the new
	// memory has to be visible there and not only in the request result.
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(),
		reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.MemoryBytes != 6<<30 || spec.MemorySwapBytes != 6<<30 {
		t.Fatalf("spec memory = %d swap = %d", spec.MemoryBytes, spec.MemorySwapBytes)
	}
	if spec.CPUMillicores != 2000 {
		t.Fatalf("spec cpu = %d, want the profile value", spec.CPUMillicores)
	}
}

func TestReconfigurePlansMatchTheInstanceStateAndChange(t *testing.T) {
	publishOff := false
	publishOn := true
	for name, testCase := range map[string]struct {
		published bool
		running   bool
		publish   bool
		patch     domain.InstanceConfigurationPatch
		expected  domain.ReconfigurePlan
	}{
		"running hardware change unpublishes and republishes": {
			published: true,
			running:   true,
			publish:   true,
			patch:     domain.InstanceConfigurationPatch{CPUMillicores: int64Pointer(4000)},
			expected: domain.ReconfigurePlan{
				RecreateContainer: true,
				Unpublish:         true,
				Publish:           true,
				Restart:           true,
			},
		},
		"stopped hardware change stays stopped": {
			patch: domain.InstanceConfigurationPatch{CPUMillicores: int64Pointer(4000)},
			expected: domain.ReconfigurePlan{
				RecreateContainer: true,
			},
		},
		"growing the disk skips the container": {
			published: true,
			running:   true,
			publish:   true,
			patch:     domain.InstanceConfigurationPatch{DiskBytes: int64Pointer(20 << 30)},
			expected: domain.ReconfigurePlan{
				ApplyQuota: true,
				Restart:    true,
			},
		},
		"turning publication off only unpublishes": {
			published: true,
			running:   true,
			publish:   true,
			patch:     domain.InstanceConfigurationPatch{Publish: &publishOff},
			expected: domain.ReconfigurePlan{
				Unpublish: true,
				Restart:   true,
			},
		},
		"turning publication on only publishes": {
			running: true,
			publish: false,
			patch:   domain.InstanceConfigurationPatch{Publish: &publishOn},
			expected: domain.ReconfigurePlan{
				Publish: true,
				Restart: true,
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			db := migratedDatabase(t)
			seedApprovedCatalog(t, db)
			repository := NewRepository(db)
			reservation := leasedInstance(t, repository, "plan", testCase.publish)
			if testCase.running {
				markAvailable(t, db, reservation.InstanceID, testCase.published)
			} else {
				markStopped(t, db, reservation.InstanceID)
			}
			result, err := repository.ReconfigureInstance(
				context.Background(),
				reconfigureInput(reservation.InstanceID, "plan", testCase.patch),
			)
			if err != nil {
				t.Fatalf("ReconfigureInstance() error = %v", err)
			}
			if result.Operation == nil {
				t.Fatal("operation = nil, want a queued operation")
			}
			var requestJSON string
			if err := db.QueryRow(
				"SELECT request_json FROM operations WHERE id = ?",
				result.Operation.OperationID,
			).Scan(&requestJSON); err != nil {
				t.Fatalf("load operation request: %v", err)
			}
			plan, err := operationPlan(domain.OperationReconfigure, requestJSON)
			if err != nil {
				t.Fatalf("operationPlan() error = %v", err)
			}
			expected, err := domain.PlanOperationWithOptions(
				domain.OperationReconfigure,
				domain.PlanOptions{Reconfigure: testCase.expected},
			)
			if err != nil {
				t.Fatalf("expected plan error = %v", err)
			}
			if len(plan.Steps) != len(expected.Steps) {
				t.Fatalf("steps = %v, want %v", plan.Steps, expected.Steps)
			}
			for index, step := range expected.Steps {
				if plan.Steps[index] != step {
					t.Fatalf("steps = %v, want %v", plan.Steps, expected.Steps)
				}
			}
		})
	}
}

func TestReconfigureAppliesPublicationWithoutAnOperationWhenStopped(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-publish", false)
	markStopped(t, db, reservation.InstanceID)
	publish := true

	result, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(reservation.InstanceID, "publish", domain.InstanceConfigurationPatch{
			Publish: &publish,
		}),
	)
	if err != nil {
		t.Fatalf("ReconfigureInstance() error = %v", err)
	}
	if result.Operation != nil {
		t.Fatalf("operation = %+v, want none for a stopped instance", result.Operation)
	}
	if !result.Configuration.Publish {
		t.Fatal("publish was not persisted")
	}
	if count := countRows(t, db, "operations"); count != 1 {
		t.Fatalf("operations = %d, want only the create operation", count)
	}
}

func TestReconfigureIsIdempotentForARetriedRequest(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-retry", true)
	markAvailable(t, db, reservation.InstanceID, true)
	input := reconfigureInput(
		reservation.InstanceID,
		"retry",
		domain.InstanceConfigurationPatch{CPUMillicores: int64Pointer(4000)},
	)

	first, err := repository.ReconfigureInstance(context.Background(), input)
	if err != nil {
		t.Fatalf("first ReconfigureInstance() error = %v", err)
	}
	second, err := repository.ReconfigureInstance(context.Background(), input)
	if err != nil {
		t.Fatalf("second ReconfigureInstance() error = %v", err)
	}
	if second.Operation == nil ||
		second.Operation.OperationID != first.Operation.OperationID ||
		!second.Operation.Reused {
		t.Fatalf("second operation = %+v", second.Operation)
	}
	if count := countRows(t, db, "operations"); count != 2 {
		t.Fatalf("operations = %d, want create plus one reconfigure", count)
	}
}

func TestReconfigureRejectsAnInstanceThatIsAlreadyBusy(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-busy", true)
	markAvailable(t, db, reservation.InstanceID, true)

	if _, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(reservation.InstanceID, "busy-one", domain.InstanceConfigurationPatch{
			CPUMillicores: int64Pointer(4000),
		}),
	); err != nil {
		t.Fatalf("first ReconfigureInstance() error = %v", err)
	}
	if _, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(reservation.InstanceID, "busy-two", domain.InstanceConfigurationPatch{
			CPUMillicores: int64Pointer(6000),
		}),
	); !errors.Is(err, domain.ErrInstanceBusy) {
		t.Fatalf("second ReconfigureInstance() error = %v, want ErrInstanceBusy", err)
	}
	// The rejected request must not leave its configuration behind.
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(),
		reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.CPUMillicores != 4000 {
		t.Fatalf("cpu = %d, want the first accepted change", spec.CPUMillicores)
	}
}

func TestReconfigureRejectsCapacityItCannotCover(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-capacity", true)
	markAvailable(t, db, reservation.InstanceID, true)
	input := reconfigureInput(
		reservation.InstanceID,
		"capacity",
		domain.InstanceConfigurationPatch{MemoryBytes: int64Pointer(64 << 30)},
	)
	input.Capacity = domain.CapacityPolicy{
		Enabled:              true,
		CPUMillicores:        16_000,
		MemoryBytes:          8 << 30,
		Pids:                 100_000,
		DiskBytes:            1 << 40,
		Inodes:               50_000_000,
		ReserveCPUMillicores: 1_000,
		ReserveMemoryBytes:   1 << 30,
		ReservePids:          1_000,
		ReserveDiskBytes:     1 << 30,
		ReserveInodes:        1_000_000,
	}

	if _, err := repository.ReconfigureInstance(
		context.Background(),
		input,
	); !errors.Is(err, domain.ErrCapacityExhausted) {
		t.Fatalf("ReconfigureInstance() error = %v, want ErrCapacityExhausted", err)
	}
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(),
		reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.MemoryBytes != 2147483648 {
		t.Fatalf("memory = %d, want the untouched profile value", spec.MemoryBytes)
	}
}

func TestReconfigureCountsOverriddenHardwareInCapacity(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	first := leasedInstance(t, repository, "config-pool-one", true)
	markAvailable(t, db, first.InstanceID, true)
	if _, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(first.InstanceID, "pool-one", domain.InstanceConfigurationPatch{
			MemoryBytes: int64Pointer(5 << 30),
		}),
	); err != nil {
		t.Fatalf("ReconfigureInstance() error = %v", err)
	}

	second := leasedInstance(t, repository, "config-pool-two", true)
	markAvailable(t, db, second.InstanceID, true)
	input := reconfigureInput(
		second.InstanceID,
		"pool-two",
		domain.InstanceConfigurationPatch{MemoryBytes: int64Pointer(4 << 30)},
	)
	input.Capacity = domain.CapacityPolicy{
		Enabled:              true,
		CPUMillicores:        16_000,
		MemoryBytes:          8 << 30,
		Pids:                 100_000,
		DiskBytes:            1 << 40,
		Inodes:               50_000_000,
		ReserveCPUMillicores: 1_000,
		ReserveMemoryBytes:   0,
		ReservePids:          1_000,
		ReserveDiskBytes:     1 << 30,
		ReserveInodes:        1_000_000,
	}
	// The first instance now holds 5 GiB because it was reconfigured, not
	// the 2 GiB its resource profile still declares.
	if _, err := repository.ReconfigureInstance(
		context.Background(),
		input,
	); !errors.Is(err, domain.ErrCapacityExhausted) {
		t.Fatalf("ReconfigureInstance() error = %v, want ErrCapacityExhausted", err)
	}
}

func TestReconfigureReportsOverriddenHardwareOnTheInstanceView(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-view", true)
	markAvailable(t, db, reservation.InstanceID, true)

	before, err := repository.GetInstance(context.Background(), reservation.InstanceID)
	if err != nil {
		t.Fatalf("GetInstance() error = %v", err)
	}
	if before.HardwareCustomized || before.ConfiguredAt != nil {
		t.Fatalf("fresh instance reported as customized: %+v", before)
	}
	if before.BootProfile.Width != 1080 || before.MemorySwapBytes != 2147483648 {
		t.Fatalf("profile values missing from the view: %+v", before)
	}

	if _, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(reservation.InstanceID, "view", domain.InstanceConfigurationPatch{
			Boot: &domain.BootProfile{
				Width: 1440, Height: 3200, DPI: 560, FPS: 60, GPUMode: "guest",
			},
		}),
	); err != nil {
		t.Fatalf("ReconfigureInstance() error = %v", err)
	}
	after, err := repository.GetInstance(context.Background(), reservation.InstanceID)
	if err != nil {
		t.Fatalf("GetInstance() error = %v", err)
	}
	if !after.HardwareCustomized ||
		after.ConfiguredAt == nil ||
		after.BootProfile.Width != 1440 {
		t.Fatalf("instance view did not report the change: %+v", after)
	}
	listed, err := repository.ListInstances(context.Background())
	if err != nil {
		t.Fatalf("ListInstances() error = %v", err)
	}
	if len(listed) != 1 || listed[0].BootProfile.Height != 3200 {
		t.Fatalf("instance list did not report the change: %+v", listed)
	}
}

func TestReconfigureRefusesDeletedAndInFlightInstances(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-state", true)
	settleOperations(t, db, reservation.InstanceID)
	for _, state := range []string{"creating", "deleting", "deleted"} {
		if _, err := db.Exec(
			"UPDATE instances SET observed_state = ? WHERE id = ?",
			state,
			reservation.InstanceID,
		); err != nil {
			t.Fatalf("seed %s instance: %v", state, err)
		}
		if _, err := repository.ReconfigureInstance(
			context.Background(),
			reconfigureInput(reservation.InstanceID, "state-"+state, domain.InstanceConfigurationPatch{
				CPUMillicores: int64Pointer(4000),
			}),
		); !errors.Is(err, domain.ErrInstanceState) {
			t.Fatalf("%s ReconfigureInstance() error = %v, want ErrInstanceState", state, err)
		}
	}
}

func TestReconfigureRejectsAProxyProfileThatIsNotEnabled(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := leasedInstance(t, repository, "config-proxy", true)
	markAvailable(t, db, reservation.InstanceID, true)
	if _, err := db.Exec(`
		INSERT INTO proxy_profiles(
			id, mode, config_json, status, enabled, created_at, updated_at
		) VALUES ('corp-http', 'http',
		          '{"host":"proxy.internal","port":3128}',
		          'blocked', 0, ?, ?)
	`, "2026-08-20T09:00:00Z", "2026-08-20T09:00:00Z"); err != nil {
		t.Fatalf("insert disabled proxy: %v", err)
	}
	disabled := "corp-http"
	if _, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(reservation.InstanceID, "proxy", domain.InstanceConfigurationPatch{
			ProxyProfileID: &disabled,
		}),
	); !errors.Is(err, domain.ErrCatalogNotApproved) {
		t.Fatalf("ReconfigureInstance() error = %v, want ErrCatalogNotApproved", err)
	}
	missing := "does-not-exist"
	if _, err := repository.ReconfigureInstance(
		context.Background(),
		reconfigureInput(reservation.InstanceID, "proxy-missing", domain.InstanceConfigurationPatch{
			ProxyProfileID: &missing,
		}),
	); !errors.Is(err, domain.ErrCatalogNotFound) {
		t.Fatalf("ReconfigureInstance() error = %v, want ErrCatalogNotFound", err)
	}
}
