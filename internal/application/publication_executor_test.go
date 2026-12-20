package application

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/publication"
)

type fakePublicationRuntime struct {
	publishedPort     int
	publishedSerial   string
	unpublishedPort   int
	unpublishedSerial string
	err               error
}

func (runtime *fakePublicationRuntime) Publish(
	_ context.Context,
	port int,
	serial string,
) (publication.DeviceStatus, error) {
	runtime.publishedPort = port
	runtime.publishedSerial = serial
	return publication.DeviceStatus{Serial: serial, Present: true, Ready: true}, runtime.err
}

func (runtime *fakePublicationRuntime) Unpublish(
	_ context.Context,
	port int,
	serial string,
) (publication.DeviceStatus, error) {
	runtime.unpublishedPort = port
	runtime.unpublishedSerial = serial
	return publication.DeviceStatus{Serial: serial}, runtime.err
}

type fakePublicationLedger struct {
	states []domain.PublicationState
}

func (ledger *fakePublicationLedger) SetPublicationState(
	_ context.Context,
	_ string,
	state domain.PublicationState,
	_ time.Time,
) error {
	ledger.states = append(ledger.states, state)
	return nil
}

func TestPublicationExecutorPublishesAndPersistsState(t *testing.T) {
	runtime := &fakePublicationRuntime{}
	ledger := &fakePublicationLedger{}
	executor, err := NewPublicationStepExecutor(
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
		ledger,
		"127.0.0.1",
	)
	if err != nil {
		t.Fatalf("NewPublicationStepExecutor() error = %v", err)
	}
	err = executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepPublishDevice,
	})
	if err != nil ||
		runtime.publishedPort != 56000 ||
		runtime.publishedSerial != "127.0.0.1:56000" {
		t.Fatalf(
			"Execute() error=%v port=%d serial=%q",
			err,
			runtime.publishedPort,
			runtime.publishedSerial,
		)
	}
	expected := []domain.PublicationState{
		domain.PublicationPublishing,
		domain.PublicationPublished,
	}
	if len(ledger.states) != len(expected) ||
		ledger.states[0] != expected[0] ||
		ledger.states[1] != expected[1] {
		t.Fatalf("states = %#v", ledger.states)
	}
}

func TestPublicationExecutorDoesNotMarkPublishedOnFailure(t *testing.T) {
	runtime := &fakePublicationRuntime{err: fmt.Errorf(
		"%w: timeout after 1m0s: <nil>",
		publication.ErrNotConverged,
	)}
	ledger := &fakePublicationLedger{}
	executor, err := NewPublicationStepExecutor(
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
		ledger,
		"127.0.0.1",
	)
	if err != nil {
		t.Fatalf("NewPublicationStepExecutor() error = %v", err)
	}
	err = executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepPublishDevice,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "PUBLICATION_TIMEOUT" ||
		!executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
	if len(ledger.states) != 1 ||
		ledger.states[0] != domain.PublicationPublishing {
		t.Fatalf("states = %#v", ledger.states)
	}
}

// The codes are persisted on operations and shown by the console, so each
// publisher failure keeps a stable code and retry decision.
func TestClassifyPublicationErrorCodes(t *testing.T) {
	for _, test := range []struct {
		err       error
		code      string
		retryable bool
	}{
		{
			fmt.Errorf("%w: endpoint mismatch", publication.ErrInvalidConfig),
			"PUBLICATION_CONFIG_INVALID",
			false,
		},
		{
			fmt.Errorf("%w: timeout", publication.ErrNotConverged),
			"PUBLICATION_TIMEOUT",
			true,
		},
		{
			errors.New("list provider adb devices: ADB server unavailable"),
			"PUBLICATION_FAILED",
			true,
		},
		{
			domain.ErrExecutionSpecNotFound,
			"EXECUTION_SPEC_NOT_FOUND",
			false,
		},
	} {
		var executionErr *ExecutionError
		if !errors.As(classifyPublicationError(test.err), &executionErr) ||
			executionErr.Code != test.code ||
			executionErr.Retryable != test.retryable {
			t.Errorf(
				"classifyPublicationError(%v) = %#v, want %s retryable=%t",
				test.err,
				executionErr,
				test.code,
				test.retryable,
			)
		}
	}
	if classifyPublicationError(nil) != nil {
		t.Error("classifyPublicationError(nil) != nil")
	}
}

func TestPublicationExecutorConfirmsAbsentBeforeUnpublished(t *testing.T) {
	runtime := &fakePublicationRuntime{}
	ledger := &fakePublicationLedger{}
	executor, err := NewPublicationStepExecutor(
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
		ledger,
		"127.0.0.1",
	)
	if err != nil {
		t.Fatalf("NewPublicationStepExecutor() error = %v", err)
	}
	err = executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepUnpublishDevice,
	})
	if err != nil ||
		runtime.unpublishedPort != 56000 ||
		len(ledger.states) != 1 ||
		ledger.states[0] != domain.PublicationUnpublished {
		t.Fatalf(
			"error=%v port=%d states=%#v",
			err,
			runtime.unpublishedPort,
			ledger.states,
		)
	}
}
