package application

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type ReservationRepository interface {
	ReserveCreate(context.Context, domain.ReservationInput) (domain.Reservation, error)
}

type IDGenerator interface {
	NewID(prefix string) (string, error)
}

type Creator struct {
	repository ReservationRepository
	ids        IDGenerator
	policy     domain.AllocationPolicy
	now        func() time.Time
}

type CreateRequest struct {
	IdempotencyKey string
	Spec           domain.CreateSpec
}

func NewCreator(
	repository ReservationRepository,
	ids IDGenerator,
	policy domain.AllocationPolicy,
) *Creator {
	return &Creator{
		repository: repository,
		ids:        ids,
		policy:     policy,
		now:        time.Now,
	}
}

func (c *Creator) Reserve(
	ctx context.Context,
	request CreateRequest,
) (domain.Reservation, error) {
	body, err := json.Marshal(request.Spec)
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("encode create request: %w", err)
	}
	hash := sha256.Sum256(body)
	instanceID, err := c.ids.NewID("ins")
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("generate instance ID: %w", err)
	}
	operationID, err := c.ids.NewID("op")
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("generate operation ID: %w", err)
	}
	serial, err := c.ids.NewID("rd")
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("generate logical serial: %w", err)
	}
	input := domain.ReservationInput{
		IdempotencyKey: request.IdempotencyKey,
		RequestHash:    hex.EncodeToString(hash[:]),
		InstanceID:     instanceID,
		OperationID:    operationID,
		LogicalSerial:  serial,
		Spec:           request.Spec,
		Policy:         c.policy,
		CreatedAt:      c.now().UTC(),
	}
	if err := input.Validate(); err != nil {
		return domain.Reservation{}, err
	}
	return c.repository.ReserveCreate(ctx, input)
}

type RandomIDGenerator struct{}

func (RandomIDGenerator) NewID(prefix string) (string, error) {
	random := make([]byte, 16)
	if _, err := rand.Read(random); err != nil {
		return "", err
	}
	return prefix + "-" + hex.EncodeToString(random), nil
}
