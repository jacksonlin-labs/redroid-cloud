package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type OperationScheduler interface {
	ScheduleOperation(
		context.Context,
		domain.OperationInput,
	) (domain.OperationTicket, error)
}

type LifecycleService struct {
	scheduler OperationScheduler
	ids       IDGenerator
	capacity  domain.CapacityPolicy
	now       func() time.Time
}

type LifecycleRequest struct {
	InstanceID     string
	IdempotencyKey string
	Type           domain.OperationType
	ResetData      bool
}

func NewLifecycleService(
	scheduler OperationScheduler,
	ids IDGenerator,
	capacity domain.CapacityPolicy,
) (*LifecycleService, error) {
	if scheduler == nil || ids == nil {
		return nil, fmt.Errorf("lifecycle service dependencies are required")
	}
	return &LifecycleService{
		scheduler: scheduler,
		ids:       ids,
		capacity:  capacity,
		now:       time.Now,
	}, nil
}

func (service *LifecycleService) Schedule(
	ctx context.Context,
	request LifecycleRequest,
) (domain.OperationTicket, error) {
	body, err := json.Marshal(struct {
		InstanceID string               `json:"instanceId"`
		Type       domain.OperationType `json:"type"`
		ResetData  bool                 `json:"resetData"`
	}{
		InstanceID: request.InstanceID,
		Type:       request.Type,
		ResetData:  request.ResetData,
	})
	if err != nil {
		return domain.OperationTicket{}, fmt.Errorf("encode lifecycle request: %w", err)
	}
	hash := sha256.Sum256(body)
	operationID, err := service.ids.NewID("op")
	if err != nil {
		return domain.OperationTicket{}, fmt.Errorf("generate operation ID: %w", err)
	}
	return service.scheduler.ScheduleOperation(ctx, domain.OperationInput{
		ID:             operationID,
		InstanceID:     request.InstanceID,
		IdempotencyKey: request.IdempotencyKey,
		RequestHash:    hex.EncodeToString(hash[:]),
		Type:           request.Type,
		ResetData:      request.ResetData,
		Capacity:       service.capacity,
		CreatedAt:      service.now().UTC(),
	})
}
