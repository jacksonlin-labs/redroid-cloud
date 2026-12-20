package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func capacityPolicy() domain.CapacityPolicy {
	return domain.CapacityPolicy{
		Enabled:              true,
		CPUMillicores:        4000,
		MemoryBytes:          6 << 30,
		Pids:                 12288,
		DiskBytes:            30 << 30,
		Inodes:               3_000_000,
		ReserveCPUMillicores: 2000,
		ReserveMemoryBytes:   2 << 30,
		ReservePids:          4096,
		ReserveDiskBytes:     10 << 30,
		ReserveInodes:        1_000_000,
	}
}

func TestReserveCreateEnforcesCapacityAndRollsBack(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	first := reservationInput("capacity-one", 56000, 56009, 20000, 20009)
	first.Policy.Capacity = capacityPolicy()
	if _, err := repository.ReserveCreate(context.Background(), first); err != nil {
		t.Fatalf("first ReserveCreate() error = %v", err)
	}
	second := reservationInput("capacity-two", 56000, 56009, 20000, 20009)
	second.Policy.Capacity = capacityPolicy()
	if _, err := repository.ReserveCreate(
		context.Background(),
		second,
	); !errors.Is(err, domain.ErrCapacityExhausted) {
		t.Fatalf("second ReserveCreate() error = %v", err)
	} else {
		var exceeded *domain.CapacityExceededError
		if !errors.As(err, &exceeded) ||
			exceeded.Resource != "cpu" ||
			exceeded.Used != 2000 ||
			exceeded.Candidate != 2000 ||
			exceeded.Usable != 2000 {
			t.Fatalf("capacity detail = %#v, %v", exceeded, err)
		}
	}
	for table, expected := range map[string]int{
		"instances":    1,
		"allocations":  1,
		"operations":   1,
		"audit_events": 1,
	} {
		if countRows(t, db, table) != expected {
			t.Fatalf("%s changed after capacity rejection", table)
		}
	}
}

func TestCapacityUsageSeparatesStoppedRuntimeFromPersistentCommitment(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	input := reservationInput("capacity-usage-stopped", 56000, 56009, 20000, 20009)
	input.Policy.Capacity = capacityPolicy()
	if _, err := repository.ReserveCreate(context.Background(), input); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE instances SET desired_state = 'stopped', observed_state = 'stopped' WHERE id = ?",
		input.InstanceID,
	); err != nil {
		t.Fatalf("mark stopped: %v", err)
	}
	usage, err := repository.CapacityUsage(context.Background())
	if err != nil {
		t.Fatalf("CapacityUsage() error = %v", err)
	}
	if usage.CPUMillicores != 0 || usage.MemoryBytes != 0 || usage.Pids != 0 {
		t.Fatalf("stopped runtime usage = %#v", usage)
	}
	if usage.DiskBytes != 10<<30 || usage.Inodes != 1_000_000 {
		t.Fatalf("persistent commitment = %#v", usage)
	}
}

// The console builds its create-form preview from CapacityUsage and the
// Controller admits from admitTotals. If the two read hardware differently, the
// form shows every row as "可创建" and the submission is then refused with
// CAPACITY_EXHAUSTED - an error the screen contradicts and nobody can act on.
// Hardware customised on the instance is what that instance actually holds.
func TestCapacityUsageCountsInstanceHardwareOverridesNotTheProfile(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	input := reservationInput("capacity-usage-override", 56000, 56009, 20000, 20009)
	input.Policy.Capacity = capacityPolicy()
	if _, err := repository.ReserveCreate(context.Background(), input); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	baseline, err := repository.CapacityUsage(context.Background())
	if err != nil {
		t.Fatalf("CapacityUsage() error = %v", err)
	}
	if _, err := db.Exec(`
		UPDATE instances
		SET cpu_millicores = ?, memory_bytes = ?, pids_limit = ?,
		    disk_bytes = ?, inode_limit = ?
		WHERE id = ?
	`,
		baseline.CPUMillicores+3000,
		baseline.MemoryBytes+(3<<30),
		baseline.Pids+2048,
		baseline.DiskBytes+(5<<30),
		baseline.Inodes+500_000,
		input.InstanceID,
	); err != nil {
		t.Fatalf("apply hardware override: %v", err)
	}

	usage, err := repository.CapacityUsage(context.Background())
	if err != nil {
		t.Fatalf("CapacityUsage() error = %v", err)
	}
	if usage.CPUMillicores != baseline.CPUMillicores+3000 ||
		usage.MemoryBytes != baseline.MemoryBytes+(3<<30) ||
		usage.Pids != baseline.Pids+2048 ||
		usage.DiskBytes != baseline.DiskBytes+(5<<30) ||
		usage.Inodes != baseline.Inodes+500_000 {
		t.Fatalf(
			"usage ignored the instance's own hardware: baseline=%#v usage=%#v",
			baseline, usage,
		)
	}
}

func TestReserveCreateReleasesStoppedInstanceRuntimeReservation(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	policy := capacityPolicy()
	first := reservationInput("capacity-stopped-one", 56000, 56009, 20000, 20009)
	first.Policy.Capacity = policy
	if _, err := repository.ReserveCreate(context.Background(), first); err != nil {
		t.Fatalf("first ReserveCreate() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE instances SET desired_state = 'stopped', observed_state = 'stopped' WHERE id = ?",
		first.InstanceID,
	); err != nil {
		t.Fatalf("mark instance stopped: %v", err)
	}
	second := reservationInput("capacity-stopped-two", 56000, 56009, 20000, 20009)
	second.Policy.Capacity = policy
	if _, err := repository.ReserveCreate(context.Background(), second); err != nil {
		t.Fatalf("second ReserveCreate() error = %v", err)
	}
}

func TestScheduleStartReadmitsStoppedRuntimeCapacity(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	policy := capacityPolicy()
	first := reservationInput("capacity-restart-one", 56000, 56009, 20000, 20009)
	first.Policy.Capacity = policy
	if _, err := repository.ReserveCreate(context.Background(), first); err != nil {
		t.Fatalf("first ReserveCreate() error = %v", err)
	}
	if _, err := db.Exec(
		"UPDATE operations SET status = 'succeeded' WHERE id = ?",
		first.OperationID,
	); err != nil {
		t.Fatalf("complete first create: %v", err)
	}
	if _, err := db.Exec(
		"UPDATE instances SET desired_state = 'stopped', observed_state = 'stopped' WHERE id = ?",
		first.InstanceID,
	); err != nil {
		t.Fatalf("mark first stopped: %v", err)
	}
	second := reservationInput("capacity-restart-two", 56000, 56009, 20000, 20009)
	second.Policy.Capacity = policy
	if _, err := repository.ReserveCreate(context.Background(), second); err != nil {
		t.Fatalf("second ReserveCreate() error = %v", err)
	}
	if _, err := repository.ScheduleOperation(
		context.Background(),
		domain.OperationInput{
			ID:             "op-capacity-restart-one",
			InstanceID:     first.InstanceID,
			IdempotencyKey: "start-capacity-restart-one",
			RequestHash:    "hash-capacity-restart-one",
			Type:           domain.OperationStart,
			Capacity:       policy,
			CreatedAt:      time.Now().UTC(),
		},
	); !errors.Is(err, domain.ErrCapacityExhausted) {
		t.Fatalf("ScheduleOperation(start) error = %v", err)
	}
}

func TestCapacityCountsActiveQuarantineDiskAndInodes(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation := reserveOperationForQuarantine(
		t,
		repository,
		domain.OperationReset,
		"capacity-quarantine",
		20000,
		20009,
	)
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	if _, err := repository.ReserveQuarantine(
		context.Background(),
		quarantineInput(reservation, now),
	); err != nil {
		t.Fatalf("ReserveQuarantine() error = %v", err)
	}
	input := reservationInput("capacity-candidate", 56000, 56009, 20000, 20009)
	policy := capacityPolicy()
	policy.CPUMillicores = 8000
	policy.ReserveCPUMillicores = 1000
	policy.MemoryBytes = 16 << 30
	policy.ReserveMemoryBytes = 1 << 30
	policy.Pids = 32768
	policy.ReservePids = 1024
	policy.DiskBytes = 35 << 30
	policy.ReserveDiskBytes = 10 << 30
	policy.Inodes = 3_500_000
	policy.ReserveInodes = 1_000_000
	input.Policy.Capacity = policy
	if _, err := repository.ReserveCreate(
		context.Background(),
		input,
	); !errors.Is(err, domain.ErrCapacityExhausted) {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
}
