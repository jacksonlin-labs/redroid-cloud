package application

import (
	"context"
	"errors"
	"net"
	"strconv"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/publication"
)

type PublicationRuntime interface {
	Publish(context.Context, int, string) (publication.DeviceStatus, error)
	Unpublish(context.Context, int, string) (publication.DeviceStatus, error)
}

type PublicationLedger interface {
	SetPublicationState(
		context.Context,
		string,
		domain.PublicationState,
		time.Time,
	) error
}

type PublicationStepExecutor struct {
	specs      InstanceExecutionSpecRepository
	runtime    PublicationRuntime
	ledger     PublicationLedger
	targetHost string
	now        func() time.Time
}

func NewPublicationStepExecutor(
	specs InstanceExecutionSpecRepository,
	runtime PublicationRuntime,
	ledger PublicationLedger,
	targetHost string,
) (*PublicationStepExecutor, error) {
	ip := net.ParseIP(targetHost)
	if specs == nil || runtime == nil || ledger == nil || ip == nil || !ip.IsLoopback() {
		return nil, errors.New("publication executor configuration is invalid")
	}
	return &PublicationStepExecutor{
		specs:      specs,
		runtime:    runtime,
		ledger:     ledger,
		targetHost: targetHost,
		now:        time.Now,
	}, nil
}

func (executor *PublicationStepExecutor) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	if operation.Step != domain.StepPublishDevice &&
		operation.Step != domain.StepUnpublishDevice {
		return &ExecutionError{
			Code:      "STEP_ADAPTER_NOT_CONFIGURED",
			Retryable: false,
			Err:       errors.New("operation step is not a publication step"),
		}
	}
	spec, err := executor.specs.LoadInstanceExecutionSpec(ctx, operation.InstanceID)
	if err != nil {
		return classifyPublicationError(err)
	}
	serial := net.JoinHostPort(executor.targetHost, strconv.Itoa(spec.ADBPort))
	switch operation.Step {
	case domain.StepPublishDevice:
		if err := executor.ledger.SetPublicationState(
			ctx,
			operation.InstanceID,
			domain.PublicationPublishing,
			executor.now().UTC(),
		); err != nil {
			return classifyPublicationError(err)
		}
		if _, err := executor.runtime.Publish(
			ctx,
			spec.ADBPort,
			serial,
		); err != nil {
			return classifyPublicationError(err)
		}
		err = executor.ledger.SetPublicationState(
			ctx,
			operation.InstanceID,
			domain.PublicationPublished,
			executor.now().UTC(),
		)
	case domain.StepUnpublishDevice:
		if _, err := executor.runtime.Unpublish(
			ctx,
			spec.ADBPort,
			serial,
		); err != nil {
			return classifyPublicationError(err)
		}
		err = executor.ledger.SetPublicationState(
			ctx,
			operation.InstanceID,
			domain.PublicationUnpublished,
			executor.now().UTC(),
		)
	}
	return classifyPublicationError(err)
}

func classifyPublicationError(err error) error {
	if err == nil {
		return nil
	}
	for _, mapping := range []struct {
		target    error
		code      string
		retryable bool
	}{
		{domain.ErrExecutionSpecNotFound, "EXECUTION_SPEC_NOT_FOUND", false},
		{publication.ErrInvalidConfig, "PUBLICATION_CONFIG_INVALID", false},
		{publication.ErrNotConverged, "PUBLICATION_TIMEOUT", true},
	} {
		if errors.Is(err, mapping.target) {
			return &ExecutionError{
				Code:      mapping.code,
				Retryable: mapping.retryable,
				Err:       err,
			}
		}
	}
	return &ExecutionError{
		Code:      "PUBLICATION_FAILED",
		Retryable: true,
		Err:       err,
	}
}
