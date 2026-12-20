package application

import (
	"context"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type fakeProvisionRepository struct {
	reservation domain.Reservation
	input       domain.ReservationInput
	lease       domain.LeaseInput
}

func (repository *fakeProvisionRepository) ReserveCreate(
	_ context.Context,
	input domain.ReservationInput,
) (domain.Reservation, error) {
	repository.input = input
	return repository.reservation, nil
}

func (repository *fakeProvisionRepository) EnsureLease(
	_ context.Context,
	input domain.LeaseInput,
) (domain.LeaseInput, error) {
	repository.lease = input
	return input, nil
}

type sequenceIDGenerator struct {
	ids []string
}

func (generator *sequenceIDGenerator) NewID(string) (string, error) {
	id := generator.ids[0]
	generator.ids = generator.ids[1:]
	return id, nil
}

func TestProvisionerReservesInstanceAndLeaseFromOneRequestHash(t *testing.T) {
	repository := &fakeProvisionRepository{
		reservation: domain.Reservation{
			InstanceID:  "ins-one",
			OperationID: "op-one",
		},
	}
	provisioner, err := NewProvisioner(
		repository,
		&sequenceIDGenerator{ids: []string{"ins-one", "op-one", "rd-one"}},
		domain.AllocationPolicy{
			ADBPortMin:   56000,
			ADBPortMax:   56099,
			ProjectIDMin: 20000,
			ProjectIDMax: 20099,
			DataRoot:     "/srv/redroid/instances",
		},
	)
	if err != nil {
		t.Fatalf("NewProvisioner() error = %v", err)
	}
	now := time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	provisioner.now = func() time.Time { return now }
	result, err := provisioner.Provision(
		context.Background(),
		ProvisionRequest{
			IdempotencyKey: "request-one",
			Spec: domain.CreateSpec{
				ImageID:           "android-14",
				ResourceProfileID: "standard",
				Publish:           true,
			},
			TTL:           2 * time.Hour,
			MaxTTL:        24 * time.Hour,
			ReclaimPolicy: domain.ReclaimResetThenStop,
		},
	)
	if err != nil {
		t.Fatalf("Provision() error = %v", err)
	}
	if repository.input.RequestHash == "" ||
		!repository.input.Spec.Publish ||
		repository.input.Lease == nil ||
		repository.input.Lease.ExpiresAt != now.Add(2*time.Hour) ||
		repository.lease.ExpiresAt != now.Add(2*time.Hour) ||
		repository.lease.MaxExpiresAt != now.Add(24*time.Hour) ||
		result.LeaseExpiresAt != repository.lease.ExpiresAt {
		t.Fatalf(
			"input=%#v lease=%#v result=%#v",
			repository.input,
			repository.lease,
			result,
		)
	}
}

func TestProvisionerCreatesManualInstanceWithoutLease(t *testing.T) {
	repository := &fakeProvisionRepository{reservation: domain.Reservation{
		InstanceID: "ins-manual", OperationID: "op-manual",
	}}
	provisioner, err := NewProvisioner(
		repository,
		&sequenceIDGenerator{ids: []string{"ins-manual", "op-manual", "rd-manual"}},
		domain.AllocationPolicy{
			ADBPortMin: 56000, ADBPortMax: 56099,
			ProjectIDMin: 20000, ProjectIDMax: 20099,
			DataRoot: "/srv/redroid/instances",
		},
	)
	if err != nil {
		t.Fatalf("NewProvisioner() error = %v", err)
	}
	result, err := provisioner.Provision(context.Background(), ProvisionRequest{
		IdempotencyKey: "request-manual",
		Spec: domain.CreateSpec{
			ImageID: "android-14", ResourceProfileID: "standard", Publish: true,
		},
		MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimDelete,
	})
	if err != nil {
		t.Fatalf("Provision() error = %v", err)
	}
	if repository.input.Lease != nil || !repository.lease.ExpiresAt.IsZero() ||
		!result.LeaseExpiresAt.IsZero() || !result.LeaseMaxAt.IsZero() {
		t.Fatalf("input=%#v lease=%#v result=%#v", repository.input, repository.lease, result)
	}
}
