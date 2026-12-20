package application

import (
	"context"
	"errors"
	"fmt"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type VolumeRuntime interface {
	Prepare(storage.VolumeSpec) error
	Validate(storage.VolumeSpec) error
}

type QuotaRuntime interface {
	Apply(context.Context, storage.QuotaSpec) error
}

type StorageStepExecutor struct {
	specs    InstanceExecutionSpecRepository
	volumes  VolumeRuntime
	quotas   QuotaRuntime
	dataRoot string
}

func NewStorageStepExecutor(
	specs InstanceExecutionSpecRepository,
	volumes VolumeRuntime,
	quotas QuotaRuntime,
	dataRoot string,
) (*StorageStepExecutor, error) {
	if specs == nil || volumes == nil || quotas == nil {
		return nil, errors.New("storage executor dependencies are required")
	}
	if _, err := domain.DataPath(dataRoot, "policy-check"); err != nil {
		return nil, errors.New("storage executor data root is invalid")
	}
	return &StorageStepExecutor{
		specs:    specs,
		volumes:  volumes,
		quotas:   quotas,
		dataRoot: dataRoot,
	}, nil
}

func (e *StorageStepExecutor) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	if operation.Step != domain.StepPrepareData &&
		operation.Step != domain.StepApplyQuota {
		return &ExecutionError{
			Code:      "STEP_ADAPTER_NOT_CONFIGURED",
			Retryable: false,
			Err:       fmt.Errorf("step %q is not a storage setup step", operation.Step),
		}
	}
	spec, err := e.specs.LoadInstanceExecutionSpec(ctx, operation.InstanceID)
	if err != nil {
		return classifyStorageExecutionError(err)
	}
	if err := spec.Validate(e.dataRoot); err != nil {
		return classifyStorageExecutionError(err)
	}
	volumeSpec := storage.VolumeSpec{
		InstanceID: spec.InstanceID,
		DataPath:   spec.DataPath,
		ProjectID:  spec.ProjectID,
	}
	diskSpec := storage.QuotaSpec{
		VolumeSpec:     volumeSpec,
		BlockHardBytes: spec.DiskBytes,
		InodeHardLimit: spec.InodeLimit,
	}
	switch operation.Step {
	case domain.StepPrepareData:
		err = e.volumes.Prepare(volumeSpec)
	case domain.StepApplyQuota:
		if err = e.volumes.Validate(volumeSpec); err == nil {
			err = e.quotas.Apply(ctx, diskSpec)
		}
	}
	return classifyStorageExecutionError(err)
}

func classifyStorageExecutionError(err error) error {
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
		{storage.ErrVolumeOwnership, "VOLUME_OWNERSHIP", false},
		{storage.ErrInvalidVolumeSpec, "VOLUME_SPEC_INVALID", false},
		{storage.ErrInvalidQuotaSpec, "QUOTA_SPEC_INVALID", false},
		{storage.ErrVolumeIO, "VOLUME_IO", true},
		{storage.ErrQuotaCommand, "QUOTA_APPLY_FAILED", true},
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
		Code:      "STORAGE_EXECUTION_FAILED",
		Retryable: false,
		Err:       err,
	}
}
