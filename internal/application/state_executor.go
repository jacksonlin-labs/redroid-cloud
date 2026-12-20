package application

import (
	"context"
	"errors"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type InstanceMarkerRepository interface {
	ApplyInstanceMarker(context.Context, domain.ClaimedOperation, time.Time) error
}

type StateStepExecutor struct {
	repository InstanceMarkerRepository
	now        func() time.Time
}

func NewStateStepExecutor(repository InstanceMarkerRepository) (*StateStepExecutor, error) {
	if repository == nil {
		return nil, errors.New("state executor repository is required")
	}
	return &StateStepExecutor{repository: repository, now: time.Now}, nil
}

func (executor *StateStepExecutor) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	switch operation.Step {
	case domain.StepMarkAvailable,
		domain.StepMarkDraining,
		domain.StepMarkStopped,
		domain.StepMarkDeleted:
	default:
		return &ExecutionError{
			Code:      "STEP_ADAPTER_NOT_CONFIGURED",
			Retryable: false,
			Err:       domain.ErrInstanceState,
		}
	}
	if err := executor.repository.ApplyInstanceMarker(
		ctx,
		operation,
		executor.now().UTC(),
	); err != nil {
		return classifyStateExecutionError(err)
	}
	return nil
}

func classifyStateExecutionError(err error) error {
	if err == nil {
		return nil
	}
	for _, mapping := range []struct {
		target error
		code   string
	}{
		{domain.ErrExecutionSpecNotFound, "INSTANCE_NOT_FOUND"},
		{domain.ErrInstanceState, "INSTANCE_STATE_INVALID"},
		{domain.ErrPublicationNotConverged, "PUBLICATION_NOT_CONVERGED"},
	} {
		if errors.Is(err, mapping.target) {
			return &ExecutionError{
				Code:      mapping.code,
				Retryable: errors.Is(err, domain.ErrPublicationNotConverged),
				Err:       err,
			}
		}
	}
	return &ExecutionError{
		Code:      "INSTANCE_STATE_UPDATE_FAILED",
		Retryable: true,
		Err:       err,
	}
}
