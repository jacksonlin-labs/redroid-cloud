package application

import (
	"context"
	"errors"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/adb"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type AndroidReadyWaiter interface {
	WaitReady(context.Context, int) (adb.ReadySnapshot, error)
}

type ADBStepExecutor struct {
	specs  InstanceExecutionSpecRepository
	waiter AndroidReadyWaiter
}

func NewADBStepExecutor(
	specs InstanceExecutionSpecRepository,
	waiter AndroidReadyWaiter,
) (*ADBStepExecutor, error) {
	if specs == nil || waiter == nil {
		return nil, errors.New("ADB executor dependencies are required")
	}
	return &ADBStepExecutor{specs: specs, waiter: waiter}, nil
}

func (executor *ADBStepExecutor) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	if operation.Step != domain.StepWaitAndroidReady {
		return &ExecutionError{
			Code:      "STEP_ADAPTER_NOT_CONFIGURED",
			Retryable: false,
			Err:       errors.New("operation step is not wait_android_ready"),
		}
	}
	spec, err := executor.specs.LoadInstanceExecutionSpec(ctx, operation.InstanceID)
	if err != nil {
		return classifyADBExecutionError(err)
	}
	if _, err := executor.waiter.WaitReady(ctx, spec.ADBPort); err != nil {
		return classifyADBExecutionError(err)
	}
	return nil
}

func classifyADBExecutionError(err error) error {
	if err == nil {
		return nil
	}
	for _, mapping := range []struct {
		target    error
		code      string
		retryable bool
	}{
		{domain.ErrExecutionSpecNotFound, "EXECUTION_SPEC_NOT_FOUND", false},
		{adb.ErrInvalidConfig, "ADB_CONFIG_INVALID", false},
		{adb.ErrUnavailable, "PROBE_ADB_UNAVAILABLE", true},
		{adb.ErrDeviceState, "ADB_DEVICE_NOT_ONLINE", true},
		{adb.ErrAndroidNotReady, "ANDROID_NOT_READY", true},
		{adb.ErrCommand, "ADB_COMMAND_FAILED", true},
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
		Code:      "ADB_PROBE_FAILED",
		Retryable: false,
		Err:       err,
	}
}
