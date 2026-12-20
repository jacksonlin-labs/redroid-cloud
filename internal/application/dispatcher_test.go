package application

import (
	"context"
	"errors"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestStepDispatcherRoutesOnlyTheExactRegisteredStep(t *testing.T) {
	var calls []domain.OperationStep
	executor := executorFunc(func(
		_ context.Context,
		operation domain.ClaimedOperation,
	) error {
		calls = append(calls, operation.Step)
		return nil
	})
	dispatcher, err := NewStepDispatcher(
		StepRegistration{Step: domain.StepPrepareData, Executor: executor},
		StepRegistration{Step: domain.StepApplyQuota, Executor: executor},
	)
	if err != nil {
		t.Fatalf("NewStepDispatcher() error = %v", err)
	}
	for _, step := range []domain.OperationStep{
		domain.StepPrepareData,
		domain.StepApplyQuota,
	} {
		if err := dispatcher.Execute(context.Background(), domain.ClaimedOperation{
			Step: step,
		}); err != nil {
			t.Fatalf("Execute(%s) error = %v", step, err)
		}
	}
	if len(calls) != 2 ||
		calls[0] != domain.StepPrepareData ||
		calls[1] != domain.StepApplyQuota {
		t.Fatalf("calls = %#v", calls)
	}
}

func TestStepDispatcherFailsClosedForUnregisteredStep(t *testing.T) {
	dispatcher, err := NewStepDispatcher(
		StepRegistration{
			Step: domain.StepPrepareData,
			Executor: executorFunc(func(
				context.Context,
				domain.ClaimedOperation,
			) error {
				return nil
			}),
		},
	)
	if err != nil {
		t.Fatalf("NewStepDispatcher() error = %v", err)
	}
	err = dispatcher.Execute(context.Background(), domain.ClaimedOperation{
		Step: domain.StepMarkAvailable,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "STEP_ADAPTER_NOT_CONFIGURED" ||
		executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
}

func TestNewStepDispatcherRejectsDuplicateOrInvalidRegistration(t *testing.T) {
	executor := executorFunc(func(
		context.Context,
		domain.ClaimedOperation,
	) error {
		return nil
	})
	tests := [][]StepRegistration{
		nil,
		{{Step: domain.StepPrepareData}},
		{{Executor: executor}},
		{
			{Step: domain.StepPrepareData, Executor: executor},
			{Step: domain.StepPrepareData, Executor: executor},
		},
	}
	for _, registrations := range tests {
		if _, err := NewStepDispatcher(registrations...); err == nil {
			t.Fatalf(
				"NewStepDispatcher(%#v) accepted invalid registrations",
				registrations,
			)
		}
	}
}
