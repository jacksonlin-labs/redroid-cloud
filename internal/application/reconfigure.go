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

type InstanceReconfigurer interface {
	ReconfigureInstance(
		context.Context,
		domain.ReconfigureInput,
	) (domain.ReconfigureResult, error)
}

// ReconfigureService turns a configuration request into the repository input:
// it mints the operation ID the change may need and derives the request hash
// that makes a retried request idempotent rather than a second change.
type ReconfigureService struct {
	repository InstanceReconfigurer
	ids        IDGenerator
	capacity   domain.CapacityPolicy
	now        func() time.Time
}

type ReconfigureRequest struct {
	InstanceID     string
	IdempotencyKey string
	Patch          domain.InstanceConfigurationPatch
}

func NewReconfigureService(
	repository InstanceReconfigurer,
	ids IDGenerator,
	capacity domain.CapacityPolicy,
) (*ReconfigureService, error) {
	if repository == nil || ids == nil {
		return nil, fmt.Errorf("reconfigure service dependencies are required")
	}
	return &ReconfigureService{
		repository: repository,
		ids:        ids,
		capacity:   capacity,
		now:        time.Now,
	}, nil
}

func (service *ReconfigureService) Reconfigure(
	ctx context.Context,
	request ReconfigureRequest,
) (domain.ReconfigureResult, error) {
	body, err := json.Marshal(struct {
		InstanceID string                            `json:"instanceId"`
		Patch      domain.InstanceConfigurationPatch `json:"patch"`
	}{
		InstanceID: request.InstanceID,
		Patch:      request.Patch,
	})
	if err != nil {
		return domain.ReconfigureResult{}, fmt.Errorf(
			"encode reconfigure request: %w",
			err,
		)
	}
	hash := sha256.Sum256(body)
	operationID, err := service.ids.NewID("op")
	if err != nil {
		return domain.ReconfigureResult{}, fmt.Errorf(
			"generate operation ID: %w",
			err,
		)
	}
	return service.repository.ReconfigureInstance(ctx, domain.ReconfigureInput{
		InstanceID:     request.InstanceID,
		IdempotencyKey: request.IdempotencyKey,
		RequestHash:    hex.EncodeToString(hash[:]),
		OperationID:    operationID,
		Patch:          request.Patch,
		Capacity:       service.capacity,
		RequestedAt:    service.now().UTC(),
	})
}
