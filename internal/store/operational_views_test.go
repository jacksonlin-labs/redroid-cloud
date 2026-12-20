package store

import (
	"context"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestOperationalViewsExposeInstancesAndAudit(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("views", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	instances, err := repository.ListInstances(context.Background())
	if err != nil {
		t.Fatalf("ListInstances() error = %v", err)
	}
	if len(instances) != 1 || instances[0].ID != reservation.InstanceID {
		t.Fatalf("instances = %#v", instances)
	}
	if reservation.DisplayName == "" || instances[0].DisplayName != reservation.DisplayName {
		t.Fatalf("display name reservation=%q instance=%q", reservation.DisplayName, instances[0].DisplayName)
	}
	if err := repository.RenameInstance(
		context.Background(),
		reservation.InstanceID,
		"Android 14 Pilot A",
		time.Now().UTC(),
	); err != nil {
		t.Fatalf("RenameInstance() error = %v", err)
	}
	renamed, err := repository.GetInstance(context.Background(), reservation.InstanceID)
	if err != nil {
		t.Fatalf("GetInstance() error = %v", err)
	}
	if renamed.DisplayName != "Android 14 Pilot A" {
		t.Fatalf("renamed instance = %#v", renamed)
	}
	events, err := repository.ListAuditEvents(context.Background(), 10)
	if err != nil {
		t.Fatalf("ListAuditEvents() error = %v", err)
	}
	if len(events) != 2 ||
		events[0].TargetID != reservation.InstanceID ||
		len(events[0].Event) == 0 {
		t.Fatalf("events = %#v", events)
	}
	quarantines, err := repository.ListQuarantines(context.Background(), "", 10)
	if err != nil {
		t.Fatalf("ListQuarantines() error = %v", err)
	}
	if len(quarantines) != 0 {
		t.Fatalf("quarantines = %#v", quarantines)
	}

	operations, err := repository.ListOperations(
		context.Background(),
		domain.OperationFilter{
			InstanceID: reservation.InstanceID,
			Status:     domain.OperationQueued,
			Type:       domain.OperationCreate,
			Limit:      10,
		},
	)
	if err != nil {
		t.Fatalf("ListOperations() error = %v", err)
	}
	if operations.Total != 1 ||
		len(operations.Operations) != 1 ||
		operations.Operations[0].ID != reservation.OperationID {
		t.Fatalf("operations = %#v", operations)
	}
}

func TestOperationalViewsAllowReleasedInstanceAllocation(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("released-view", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if _, err := db.Exec(`DELETE FROM allocations WHERE instance_id = ?`, reservation.InstanceID); err != nil {
		t.Fatalf("release allocation: %v", err)
	}

	instances, err := repository.ListInstances(context.Background())
	if err != nil {
		t.Fatalf("ListInstances() error = %v", err)
	}
	if len(instances) != 1 || instances[0].ADBPort != 0 || instances[0].DataPath != "" || instances[0].ProjectID != 0 {
		t.Fatalf("instances = %#v", instances)
	}

	instance, err := repository.GetInstance(context.Background(), reservation.InstanceID)
	if err != nil {
		t.Fatalf("GetInstance() error = %v", err)
	}
	if instance.ADBPort != 0 || instance.DataPath != "" || instance.ProjectID != 0 {
		t.Fatalf("instance = %#v", instance)
	}
}
