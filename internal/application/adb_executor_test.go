package application

import (
	"context"
	"errors"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/adb"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type fakeReadyWaiter struct {
	port int
	err  error
}

func (waiter *fakeReadyWaiter) WaitReady(
	_ context.Context,
	port int,
) (adb.ReadySnapshot, error) {
	waiter.port = port
	return adb.ReadySnapshot{}, waiter.err
}

func TestADBStepExecutorWaitsOnAllocatedPort(t *testing.T) {
	spec := validExecutionSpec()
	waiter := &fakeReadyWaiter{}
	executor, err := NewADBStepExecutor(
		fakeExecutionSpecs{spec: spec},
		waiter,
	)
	if err != nil {
		t.Fatalf("NewADBStepExecutor() error = %v", err)
	}
	err = executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: spec.InstanceID,
		Step:       domain.StepWaitAndroidReady,
	})
	if err != nil || waiter.port != spec.ADBPort {
		t.Fatalf("Execute() error = %v, port = %d", err, waiter.port)
	}
}

func TestADBStepExecutorMapsReadinessFailure(t *testing.T) {
	executor, err := NewADBStepExecutor(
		fakeExecutionSpecs{spec: validExecutionSpec()},
		&fakeReadyWaiter{err: adb.ErrAndroidNotReady},
	)
	if err != nil {
		t.Fatalf("NewADBStepExecutor() error = %v", err)
	}
	err = executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepWaitAndroidReady,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "ANDROID_NOT_READY" ||
		!executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
}
