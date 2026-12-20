package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type QuarantineLedger interface {
	ReserveQuarantine(
		context.Context,
		domain.QuarantineInput,
	) (domain.Quarantine, error)
	LoadQuarantineByOperation(context.Context, string) (domain.Quarantine, error)
	MarkQuarantineMoved(context.Context, string, time.Time) error
	RotateProjectAllocation(
		context.Context,
		string,
		int,
		int,
		time.Time,
	) (int, error)
	ReleaseAllocationToQuarantine(context.Context, string, time.Time) error
}

type QuarantineFilesystem interface {
	Move(storage.QuarantineSpec) error
}

type QuarantineExecutorPolicy struct {
	DataRoot        string
	QuarantineRoot  string
	ProjectIDMin    int
	ProjectIDMax    int
	ResetRetention  time.Duration
	DeleteRetention time.Duration
}

type QuarantineStepExecutor struct {
	specs      InstanceExecutionSpecRepository
	ledger     QuarantineLedger
	filesystem QuarantineFilesystem
	policy     QuarantineExecutorPolicy
	now        func() time.Time
}

func NewQuarantineStepExecutor(
	specs InstanceExecutionSpecRepository,
	ledger QuarantineLedger,
	filesystem QuarantineFilesystem,
	policy QuarantineExecutorPolicy,
) (*QuarantineStepExecutor, error) {
	if specs == nil || ledger == nil || filesystem == nil {
		return nil, errors.New("quarantine executor dependencies are required")
	}
	if _, err := domain.DataPath(policy.DataRoot, "policy-check"); err != nil {
		return nil, errors.New("quarantine data root is invalid")
	}
	if _, err := domain.QuarantinePath(
		policy.QuarantineRoot,
		"policy-check",
		"operation-check",
	); err != nil {
		return nil, errors.New("quarantine root is invalid")
	}
	if policy.ProjectIDMin < 1 ||
		policy.ProjectIDMin > policy.ProjectIDMax ||
		policy.ResetRetention <= 0 ||
		policy.DeleteRetention <= 0 {
		return nil, errors.New("quarantine executor policy is invalid")
	}
	return &QuarantineStepExecutor{
		specs:      specs,
		ledger:     ledger,
		filesystem: filesystem,
		policy:     policy,
		now:        time.Now,
	}, nil
}

func (e *QuarantineStepExecutor) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	switch operation.Step {
	case domain.StepQuarantineData:
		return e.move(ctx, operation)
	case domain.StepRotateProjectID:
		quarantine, err := e.ledger.LoadQuarantineByOperation(ctx, operation.ID)
		if err == nil {
			_, err = e.ledger.RotateProjectAllocation(
				ctx,
				quarantine.ID,
				e.policy.ProjectIDMin,
				e.policy.ProjectIDMax,
				e.now().UTC(),
			)
		}
		return classifyQuarantineExecutionError(err)
	case domain.StepReleaseAllocation:
		quarantine, err := e.ledger.LoadQuarantineByOperation(ctx, operation.ID)
		if err == nil {
			err = e.ledger.ReleaseAllocationToQuarantine(
				ctx,
				quarantine.ID,
				e.now().UTC(),
			)
		}
		return classifyQuarantineExecutionError(err)
	default:
		return &ExecutionError{
			Code:      "STEP_ADAPTER_NOT_CONFIGURED",
			Retryable: false,
			Err:       fmt.Errorf("step %q is not a quarantine step", operation.Step),
		}
	}
}

func (e *QuarantineStepExecutor) move(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	retention, err := e.retentionFor(operation.Type)
	if err != nil {
		return classifyQuarantineExecutionError(err)
	}
	spec, err := e.specs.LoadInstanceExecutionSpec(ctx, operation.InstanceID)
	if err != nil {
		return classifyQuarantineExecutionError(err)
	}
	if err := spec.Validate(e.policy.DataRoot); err != nil {
		return classifyQuarantineExecutionError(err)
	}
	now := e.now().UTC()
	quarantine, err := e.ledger.LoadQuarantineByOperation(ctx, operation.ID)
	if errors.Is(err, domain.ErrQuarantineNotFound) {
		quarantine, err = e.ledger.ReserveQuarantine(ctx, domain.QuarantineInput{
			ID:             "q-" + operation.ID,
			OperationID:    operation.ID,
			InstanceID:     operation.InstanceID,
			SourceDataPath: spec.DataPath,
			QuarantineRoot: e.policy.QuarantineRoot,
			ProjectID:      spec.ProjectID,
			CreatedAt:      now,
			RetentionUntil: now.Add(retention),
		})
	}
	if err != nil {
		return classifyQuarantineExecutionError(err)
	}
	err = e.filesystem.Move(storage.QuarantineSpec{
		VolumeSpec: storage.VolumeSpec{
			InstanceID: spec.InstanceID,
			DataPath:   spec.DataPath,
			ProjectID:  spec.ProjectID,
		},
		OperationID:    operation.ID,
		QuarantinePath: quarantine.QuarantinePath,
	})
	if err != nil {
		return classifyQuarantineExecutionError(err)
	}
	return classifyQuarantineExecutionError(
		e.ledger.MarkQuarantineMoved(ctx, quarantine.ID, e.now().UTC()),
	)
}

func (e *QuarantineStepExecutor) retentionFor(
	operationType domain.OperationType,
) (time.Duration, error) {
	switch operationType {
	case domain.OperationReset, domain.OperationRebuild, domain.OperationReclaim:
		return e.policy.ResetRetention, nil
	case domain.OperationDelete:
		return e.policy.DeleteRetention, nil
	default:
		return 0, fmt.Errorf(
			"%w: operation %q cannot quarantine data",
			domain.ErrQuarantineState,
			operationType,
		)
	}
}

func classifyQuarantineExecutionError(err error) error {
	if err == nil {
		return nil
	}
	for _, mapping := range []struct {
		target    error
		code      string
		retryable bool
	}{
		{domain.ErrExecutionSpecNotFound, "EXECUTION_SPEC_NOT_FOUND", false},
		{domain.ErrCatalogNotApproved, "CATALOG_NOT_APPROVED", false},
		{domain.ErrInvalidExecutionSpec, "EXECUTION_SPEC_INVALID", false},
		{domain.ErrQuarantineConflict, "QUARANTINE_CONFLICT", false},
		{domain.ErrQuarantineNotFound, "QUARANTINE_NOT_FOUND", false},
		{domain.ErrQuarantineState, "QUARANTINE_STATE_INVALID", false},
		{domain.ErrCapacityExhausted, "PROJECT_ID_EXHAUSTED", false},
		{storage.ErrInvalidQuarantineSpec, "QUARANTINE_SPEC_INVALID", false},
		{storage.ErrQuarantineConflict, "QUARANTINE_FILESYSTEM_CONFLICT", false},
		{storage.ErrVolumeOwnership, "VOLUME_OWNERSHIP", false},
		{storage.ErrQuarantineIO, "QUARANTINE_IO", true},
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
		Code:      "QUARANTINE_EXECUTION_FAILED",
		Retryable: false,
		Err:       err,
	}
}
