package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type ProvisionRepository interface {
	ReserveCreate(context.Context, domain.ReservationInput) (domain.Reservation, error)
	EnsureLease(context.Context, domain.LeaseInput) (domain.LeaseInput, error)
}

type ProvisionRequest struct {
	IdempotencyKey string
	Spec           domain.CreateSpec
	TTL            time.Duration
	MaxTTL         time.Duration
	ReclaimPolicy  domain.ReclaimPolicy
}

type ProvisionResult struct {
	domain.Reservation
	LeaseExpiresAt time.Time `json:"leaseExpiresAt,omitempty"`
	LeaseMaxAt     time.Time `json:"leaseMaxAt,omitempty"`
}

type Provisioner struct {
	repository ProvisionRepository
	ids        IDGenerator
	policy     domain.AllocationPolicy
	now        func() time.Time
}

func NewProvisioner(
	repository ProvisionRepository,
	ids IDGenerator,
	policy domain.AllocationPolicy,
) (*Provisioner, error) {
	if repository == nil || ids == nil {
		return nil, errors.New("provisioner dependencies are required")
	}
	return &Provisioner{
		repository: repository,
		ids:        ids,
		policy:     policy,
		now:        time.Now,
	}, nil
}

func (provisioner *Provisioner) Provision(
	ctx context.Context,
	request ProvisionRequest,
) (ProvisionResult, error) {
	if request.TTL < 0 ||
		(request.TTL > 0 && request.MaxTTL < request.TTL) ||
		!request.ReclaimPolicy.Valid() {
		return ProvisionResult{}, errors.New("lease policy is invalid")
	}
	body, err := json.Marshal(request)
	if err != nil {
		return ProvisionResult{}, fmt.Errorf("encode provision request: %w", err)
	}
	hash := sha256.Sum256(body)
	instanceID, err := provisioner.ids.NewID("ins")
	if err != nil {
		return ProvisionResult{}, fmt.Errorf("generate instance ID: %w", err)
	}
	operationID, err := provisioner.ids.NewID("op")
	if err != nil {
		return ProvisionResult{}, fmt.Errorf("generate operation ID: %w", err)
	}
	logicalSerial, err := provisioner.ids.NewID("rd")
	if err != nil {
		return ProvisionResult{}, fmt.Errorf("generate logical serial: %w", err)
	}
	now := provisioner.now().UTC()
	var leaseInput *domain.LeaseInput
	if request.TTL > 0 {
		leaseInput = &domain.LeaseInput{
			InstanceID:    instanceID,
			ExpiresAt:     now.Add(request.TTL),
			MaxExpiresAt:  now.Add(request.MaxTTL),
			ReclaimPolicy: request.ReclaimPolicy,
			CreatedAt:     now,
		}
	}
	reservation, err := provisioner.repository.ReserveCreate(
		ctx,
		domain.ReservationInput{
			IdempotencyKey: request.IdempotencyKey,
			RequestHash:    hex.EncodeToString(hash[:]),
			InstanceID:     instanceID,
			OperationID:    operationID,
			LogicalSerial:  logicalSerial,
			Spec:           request.Spec,
			Policy:         provisioner.policy,
			Lease:          leaseInput,
			CreatedAt:      now,
		},
	)
	if err != nil {
		return ProvisionResult{}, err
	}
	if leaseInput == nil {
		return ProvisionResult{Reservation: reservation}, nil
	}
	expiresAt := now.Add(request.TTL)
	maxAt := now.Add(request.MaxTTL)
	lease, err := provisioner.repository.EnsureLease(
		ctx,
		domain.LeaseInput{
			InstanceID:    reservation.InstanceID,
			ExpiresAt:     expiresAt,
			MaxExpiresAt:  maxAt,
			ReclaimPolicy: request.ReclaimPolicy,
			CreatedAt:     now,
		},
	)
	if err != nil {
		return ProvisionResult{}, err
	}
	return ProvisionResult{
		Reservation:    reservation,
		LeaseExpiresAt: lease.ExpiresAt,
		LeaseMaxAt:     lease.MaxExpiresAt,
	}, nil
}
