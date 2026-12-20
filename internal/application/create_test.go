package application

import (
	"context"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type captureRepository struct {
	inputs []domain.ReservationInput
}

func (r *captureRepository) ReserveCreate(
	_ context.Context,
	input domain.ReservationInput,
) (domain.Reservation, error) {
	r.inputs = append(r.inputs, input)
	return domain.Reservation{InstanceID: input.InstanceID}, nil
}

type sequenceIDs struct {
	values []string
}

func (s *sequenceIDs) NewID(string) (string, error) {
	value := s.values[0]
	s.values = s.values[1:]
	return value, nil
}

func TestCreatorBuildsDeterministicRequestHashAndExplicitReservation(t *testing.T) {
	repository := &captureRepository{}
	creator := NewCreator(
		repository,
		&sequenceIDs{values: []string{
			"ins-first", "op-first", "rd-first",
			"ins-second", "op-second", "rd-second",
		}},
		domain.AllocationPolicy{
			ADBPortMin:   56000,
			ADBPortMax:   56099,
			ProjectIDMin: 20000,
			ProjectIDMax: 20099,
			DataRoot:     "/srv/redroid/instances",
			Network:      testNetworkPolicy(),
		},
	)
	request := CreateRequest{
		IdempotencyKey: "request-1",
		Spec: domain.CreateSpec{
			ImageID:           "android-14",
			ResourceProfileID: "standard",
		},
	}
	if _, err := creator.Reserve(context.Background(), request); err != nil {
		t.Fatalf("first Reserve() error = %v", err)
	}
	if _, err := creator.Reserve(context.Background(), request); err != nil {
		t.Fatalf("second Reserve() error = %v", err)
	}
	if len(repository.inputs) != 2 {
		t.Fatalf("input count = %d", len(repository.inputs))
	}
	if repository.inputs[0].RequestHash != repository.inputs[1].RequestHash {
		t.Fatal("equivalent requests produced different hashes")
	}
	if repository.inputs[0].InstanceID == repository.inputs[1].InstanceID {
		t.Fatal("ID generator was not called for each request")
	}
}
