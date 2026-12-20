package application

import (
	"context"
	"errors"
	"fmt"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type StepRegistration struct {
	Step     domain.OperationStep
	Executor StepExecutor
}

type StepDispatcher struct {
	executors map[domain.OperationStep]StepExecutor
}

func NewStepDispatcher(registrations ...StepRegistration) (*StepDispatcher, error) {
	if len(registrations) == 0 {
		return nil, errors.New("at least one step registration is required")
	}
	executors := make(map[domain.OperationStep]StepExecutor, len(registrations))
	for _, registration := range registrations {
		if registration.Step == "" || registration.Executor == nil {
			return nil, errors.New("step registration is invalid")
		}
		if _, exists := executors[registration.Step]; exists {
			return nil, fmt.Errorf(
				"step %q is registered more than once",
				registration.Step,
			)
		}
		executors[registration.Step] = registration.Executor
	}
	return &StepDispatcher{executors: executors}, nil
}

func (d *StepDispatcher) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	executor, exists := d.executors[operation.Step]
	if !exists {
		return &ExecutionError{
			Code:      "STEP_ADAPTER_NOT_CONFIGURED",
			Retryable: false,
			Err:       fmt.Errorf("step %q has no registered executor", operation.Step),
		}
	}
	return executor.Execute(ctx, operation)
}
