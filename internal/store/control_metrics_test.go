package store

import (
	"context"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestControlPlaneMetricsReportLifecycleReservations(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("metrics", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if err := repository.CreateLease(
		context.Background(),
		domain.LeaseInput{
			InstanceID:    reservation.InstanceID,
			ExpiresAt:     time.Now().UTC().Add(time.Hour),
			MaxExpiresAt:  time.Now().UTC().Add(24 * time.Hour),
			ReclaimPolicy: domain.ReclaimStop,
			CreatedAt:     time.Now().UTC(),
		},
	); err != nil {
		t.Fatalf("CreateLease() error = %v", err)
	}
	metrics, err := repository.ControlPlaneMetrics(context.Background())
	if err != nil {
		t.Fatalf("ControlPlaneMetrics() error = %v", err)
	}
	if metrics.InstancesByState[domain.StateRequested] != 1 ||
		metrics.OperationsByStatus[domain.OperationQueued] != 1 ||
		metrics.LeasesByStatus[domain.LeaseActive] != 1 ||
		metrics.ActiveADBPorts != 1 ||
		metrics.ActiveProjectIDs != 1 {
		t.Fatalf("metrics = %#v", metrics)
	}
}
