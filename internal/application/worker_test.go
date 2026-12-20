package application

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type fakeOperationQueue struct {
	operation domain.ClaimedOperation
	claimErr  error
	completed bool
	failed    bool
	failure   domain.StepFailure
	retryAt   time.Time
}

func (q *fakeOperationQueue) ClaimNextOperation(
	context.Context,
	string,
	time.Time,
	time.Duration,
) (domain.ClaimedOperation, error) {
	return q.operation, q.claimErr
}

func (q *fakeOperationQueue) CompleteOperationStep(
	_ context.Context,
	operationID string,
	_ string,
	step domain.OperationStep,
	_ time.Time,
) error {
	if operationID != q.operation.ID || step != q.operation.Step {
		return errors.New("unexpected completion")
	}
	q.completed = true
	return nil
}

func (q *fakeOperationQueue) FailOperationStep(
	_ context.Context,
	operationID string,
	_ string,
	failure domain.StepFailure,
	retryAt time.Time,
	_ time.Time,
) error {
	if operationID != q.operation.ID {
		return errors.New("unexpected failure")
	}
	q.failed = true
	q.failure = failure
	q.retryAt = retryAt
	return nil
}

type executorFunc func(context.Context, domain.ClaimedOperation) error

func (function executorFunc) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	return function(ctx, operation)
}

func newTestWorker(
	t *testing.T,
	queue OperationQueue,
	executor StepExecutor,
) *Worker {
	t.Helper()
	worker, err := NewWorker(WorkerConfig{
		ID:          "worker-1",
		Lease:       time.Minute,
		StepTimeout: 30 * time.Second,
		BaseBackoff: 5 * time.Second,
		MaxBackoff:  time.Minute,
	}, queue, executor)
	if err != nil {
		t.Fatalf("NewWorker() error = %v", err)
	}
	worker.now = func() time.Time {
		return time.Date(2026, time.July, 24, 14, 0, 0, 0, time.UTC)
	}
	return worker
}

func claimedOperation() domain.ClaimedOperation {
	return domain.ClaimedOperation{
		ID:          "op-1",
		InstanceID:  "ins-1",
		Type:        domain.OperationCreate,
		Step:        domain.StepPrepareData,
		Attempt:     2,
		MaxAttempts: 5,
	}
}

func TestWorkerCompletesSuccessfulStep(t *testing.T) {
	queue := &fakeOperationQueue{operation: claimedOperation()}
	worker := newTestWorker(
		t,
		queue,
		executorFunc(func(
			context.Context,
			domain.ClaimedOperation,
		) error {
			return nil
		}),
	)
	worked, err := worker.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if !worked || !queue.completed || queue.failed {
		t.Fatalf(
			"worked=%t completed=%t failed=%t",
			worked,
			queue.completed,
			queue.failed,
		)
	}
}

func TestWorkerClassifiesFailureAndUsesExponentialBackoff(t *testing.T) {
	queue := &fakeOperationQueue{operation: claimedOperation()}
	worker := newTestWorker(
		t,
		queue,
		executorFunc(func(
			context.Context,
			domain.ClaimedOperation,
		) error {
			return &ExecutionError{
				Code:      "DOCKER_UNAVAILABLE",
				Retryable: true,
				Err:       errors.New("connection refused"),
			}
		}),
	)
	if _, err := worker.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if !queue.failed || queue.completed {
		t.Fatalf("completed=%t failed=%t", queue.completed, queue.failed)
	}
	if queue.failure.Code != "DOCKER_UNAVAILABLE" ||
		!queue.failure.Retryable ||
		queue.failure.Detail != "connection refused" {
		t.Fatalf("failure = %#v", queue.failure)
	}
	expected := worker.now().Add(20 * time.Second)
	if !queue.retryAt.Equal(expected) {
		t.Fatalf("retryAt=%s want=%s", queue.retryAt, expected)
	}
}

func TestWorkerLeavesClaimForLeaseRecoveryWhenParentIsCanceled(t *testing.T) {
	queue := &fakeOperationQueue{operation: claimedOperation()}
	worker := newTestWorker(
		t,
		queue,
		executorFunc(func(
			ctx context.Context,
			_ domain.ClaimedOperation,
		) error {
			return ctx.Err()
		}),
	)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	worked, err := worker.RunOnce(ctx)
	if !worked || !errors.Is(err, context.Canceled) {
		t.Fatalf("worked=%t error=%v", worked, err)
	}
	if queue.completed || queue.failed {
		t.Fatal("canceled worker checkpointed an uncertain external step")
	}
}

func TestWorkerReturnsIdleForEmptyQueue(t *testing.T) {
	queue := &fakeOperationQueue{claimErr: domain.ErrNoOperation}
	worker := newTestWorker(
		t,
		queue,
		executorFunc(func(
			context.Context,
			domain.ClaimedOperation,
		) error {
			t.Fatal("executor called for empty queue")
			return nil
		}),
	)
	worked, err := worker.RunOnce(context.Background())
	if err != nil || worked {
		t.Fatalf("worked=%t error=%v", worked, err)
	}
}

func TestNewWorkerRejectsLeaseShorterThanStepTimeout(t *testing.T) {
	_, err := NewWorker(
		WorkerConfig{
			ID:          "worker",
			Lease:       time.Second,
			StepTimeout: time.Second,
			BaseBackoff: time.Second,
			MaxBackoff:  time.Minute,
		},
		&fakeOperationQueue{},
		executorFunc(func(context.Context, domain.ClaimedOperation) error {
			return nil
		}),
	)
	if err == nil {
		t.Fatal("NewWorker() accepted unsafe lease")
	}
}
