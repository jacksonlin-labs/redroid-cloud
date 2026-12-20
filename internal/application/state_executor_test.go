package application

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type fakeMarkerRepository struct {
	operation domain.ClaimedOperation
	err       error
}

func (repository *fakeMarkerRepository) ApplyInstanceMarker(
	_ context.Context,
	operation domain.ClaimedOperation,
	_ time.Time,
) error {
	repository.operation = operation
	return repository.err
}

func TestStateStepExecutorRoutesLifecycleMarkers(t *testing.T) {
	repository := &fakeMarkerRepository{}
	executor, err := NewStateStepExecutor(repository)
	if err != nil {
		t.Fatalf("NewStateStepExecutor() error = %v", err)
	}
	operation := domain.ClaimedOperation{
		InstanceID: "ins-one",
		Type:       domain.OperationStop,
		Step:       domain.StepMarkStopped,
	}
	if err := executor.Execute(context.Background(), operation); err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if repository.operation != operation {
		t.Fatalf("operation = %#v", repository.operation)
	}
}

func TestStateStepExecutorMapsPublicationGateAsRetryable(t *testing.T) {
	executor, err := NewStateStepExecutor(&fakeMarkerRepository{
		err: domain.ErrPublicationNotConverged,
	})
	if err != nil {
		t.Fatalf("NewStateStepExecutor() error = %v", err)
	}
	err = executor.Execute(context.Background(), domain.ClaimedOperation{
		Step: domain.StepMarkStopped,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "PUBLICATION_NOT_CONVERGED" ||
		!executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
}
