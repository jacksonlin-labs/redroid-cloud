package store

import (
	"context"
	"errors"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestLoadInstanceExecutionSpecJoinsApprovedCatalogAndAllocation(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("execution", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(),
		reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.InstanceID != reservation.InstanceID ||
		spec.LogicalSerial != reservation.LogicalSerial ||
		spec.ImageID != "android-14" ||
		spec.ImageStatus != "approved" ||
		spec.ResourceStatus != "approved" ||
		spec.ProxyMode != "none" ||
		spec.ADBPort != reservation.ADBPort ||
		spec.ProjectID != reservation.ProjectID ||
		spec.DataPath != reservation.DataPath ||
		spec.CPUMillicores != 2000 ||
		spec.Boot.Width != 1080 ||
		spec.Boot.Height != 2400 ||
		spec.Boot.GPUMode != "guest" {
		t.Fatalf("execution spec = %#v", spec)
	}
	if err := spec.Validate("/srv/redroid/instances"); err != nil {
		t.Fatalf("execution spec Validate() error = %v", err)
	}
}

func TestLoadInstanceExecutionSpecRejectsMissingOrReleasedAllocation(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	if _, err := repository.LoadInstanceExecutionSpec(
		context.Background(),
		"missing",
	); !errors.Is(err, domain.ErrExecutionSpecNotFound) {
		t.Fatalf("missing execution spec error = %v", err)
	}
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("released", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if _, err := db.Exec(
		`UPDATE allocations
		 SET adb_released_at = datetime('now'),
		     project_released_at = datetime('now'),
		     released_at = datetime('now')
		 WHERE instance_id = ?`,
		reservation.InstanceID,
	); err != nil {
		t.Fatalf("release allocation: %v", err)
	}
	if _, err := repository.LoadInstanceExecutionSpec(
		context.Background(),
		reservation.InstanceID,
	); !errors.Is(err, domain.ErrExecutionSpecNotFound) {
		t.Fatalf("released execution spec error = %v", err)
	}
}

func TestLoadInstanceExecutionSpecStrictlyDecodesBootProfile(t *testing.T) {
	tests := []string{
		`{"width":1080,"height":1920,"dpi":420,"fps":60,"gpuMode":"guest","extra":true}`,
		`{"width":1080`,
		`{"width":1080} {}`,
	}
	for _, body := range tests {
		t.Run(body, func(t *testing.T) {
			db := migratedDatabase(t)
			seedApprovedCatalog(t, db)
			repository := NewRepository(db)
			reservation, err := repository.ReserveCreate(
				context.Background(),
				reservationInput("strict", 56000, 56009, 20000, 20009),
			)
			if err != nil {
				t.Fatalf("ReserveCreate() error = %v", err)
			}
			if _, err := db.Exec(
				"UPDATE resource_profiles SET boot_profile_json = ? WHERE id = 'standard'",
				body,
			); err != nil {
				t.Fatalf("update boot profile: %v", err)
			}
			if _, err := repository.LoadInstanceExecutionSpec(
				context.Background(),
				reservation.InstanceID,
			); !errors.Is(err, domain.ErrInvalidExecutionSpec) {
				t.Fatalf("invalid boot profile error = %v", err)
			}
		})
	}
}
