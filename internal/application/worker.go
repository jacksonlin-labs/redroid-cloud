package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type OperationQueue interface {
	ClaimNextOperation(
		context.Context,
		string,
		time.Time,
		time.Duration,
	) (domain.ClaimedOperation, error)
	CompleteOperationStep(
		context.Context,
		string,
		string,
		domain.OperationStep,
		time.Time,
	) error
	FailOperationStep(
		context.Context,
		string,
		string,
		domain.StepFailure,
		time.Time,
		time.Time,
	) error
}

type StepExecutor interface {
	Execute(context.Context, domain.ClaimedOperation) error
}

type Worker struct {
	id          string
	queue       OperationQueue
	executor    StepExecutor
	lease       time.Duration
	stepTimeout time.Duration
	baseBackoff time.Duration
	maxBackoff  time.Duration
	now         func() time.Time
}

type WorkerConfig struct {
	ID          string
	Lease       time.Duration
	StepTimeout time.Duration
	BaseBackoff time.Duration
	MaxBackoff  time.Duration
}

type ExecutionError struct {
	Code      string
	Retryable bool
	Err       error
}

func (e *ExecutionError) Error() string {
	if e.Err == nil {
		return e.Code
	}
	return e.Code + ": " + e.Err.Error()
}

func (e *ExecutionError) Unwrap() error {
	return e.Err
}

func NewWorker(
	config WorkerConfig,
	queue OperationQueue,
	executor StepExecutor,
) (*Worker, error) {
	if config.ID == "" {
		return nil, errors.New("worker ID must not be empty")
	}
	if queue == nil || executor == nil {
		return nil, errors.New("worker queue and executor are required")
	}
	if config.Lease <= 0 ||
		config.StepTimeout <= 0 ||
		config.BaseBackoff <= 0 ||
		config.MaxBackoff < config.BaseBackoff {
		return nil, errors.New("worker durations are invalid")
	}
	if config.Lease <= config.StepTimeout {
		return nil, errors.New("worker lease must exceed step timeout")
	}
	return &Worker{
		id:          config.ID,
		queue:       queue,
		executor:    executor,
		lease:       config.Lease,
		stepTimeout: config.StepTimeout,
		baseBackoff: config.BaseBackoff,
		maxBackoff:  config.MaxBackoff,
		now:         time.Now,
	}, nil
}

func (w *Worker) RunOnce(ctx context.Context) (bool, error) {
	claimedAt := w.now().UTC()
	operation, err := w.queue.ClaimNextOperation(
		ctx,
		w.id,
		claimedAt,
		w.lease,
	)
	if errors.Is(err, domain.ErrNoOperation) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("claim operation: %w", err)
	}

	stepContext, cancel := context.WithTimeout(ctx, w.stepTimeout)
	executionErr := w.executor.Execute(stepContext, operation)
	cancel()
	completedAt := w.now().UTC()
	if executionErr == nil {
		if err := w.queue.CompleteOperationStep(
			ctx,
			operation.ID,
			w.id,
			operation.Step,
			completedAt,
		); err != nil {
			return true, fmt.Errorf("checkpoint operation step: %w", err)
		}
		return true, nil
	}
	if ctx.Err() != nil {
		return true, ctx.Err()
	}

	failure := classifyExecutionError(executionErr)
	retryAt := completedAt.Add(w.backoff(operation.Attempt))
	if err := w.queue.FailOperationStep(
		ctx,
		operation.ID,
		w.id,
		failure,
		retryAt,
		completedAt,
	); err != nil {
		return true, fmt.Errorf("record operation failure: %w", err)
	}
	return true, nil
}

func (w *Worker) backoff(previousFailures int) time.Duration {
	delay := w.baseBackoff
	for range max(previousFailures, 0) {
		if delay >= w.maxBackoff || delay > w.maxBackoff/2 {
			return w.maxBackoff
		}
		delay *= 2
	}
	return delay
}

func classifyExecutionError(err error) domain.StepFailure {
	var executionError *ExecutionError
	if errors.As(err, &executionError) {
		detail := ""
		if executionError.Err != nil {
			detail = executionError.Err.Error()
		}
		return domain.StepFailure{
			Code:      executionError.Code,
			Detail:    detail,
			Retryable: executionError.Retryable,
		}
	}
	code := "STEP_EXECUTION_FAILED"
	if errors.Is(err, context.DeadlineExceeded) {
		code = "STEP_TIMEOUT"
	}
	return domain.StepFailure{
		Code:      code,
		Detail:    err.Error(),
		Retryable: true,
	}
}
