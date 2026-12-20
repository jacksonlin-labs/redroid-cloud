package application

import (
	"context"
	"errors"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type fakeVolumeRuntime struct {
	prepared  *storage.VolumeSpec
	validated *storage.VolumeSpec
	err       error
}

func (f *fakeVolumeRuntime) Prepare(spec storage.VolumeSpec) error {
	f.prepared = &spec
	return f.err
}

func (f *fakeVolumeRuntime) Validate(spec storage.VolumeSpec) error {
	f.validated = &spec
	return f.err
}

type fakeQuotaRuntime struct {
	applied *storage.QuotaSpec
	err     error
}

func (f *fakeQuotaRuntime) Apply(
	_ context.Context,
	spec storage.QuotaSpec,
) error {
	f.applied = &spec
	return f.err
}

func newStorageExecutor(
	t *testing.T,
	specs InstanceExecutionSpecRepository,
	volumes VolumeRuntime,
	quotas QuotaRuntime,
) *StorageStepExecutor {
	t.Helper()
	executor, err := NewStorageStepExecutor(
		specs,
		volumes,
		quotas,
		"/srv/redroid/instances",
	)
	if err != nil {
		t.Fatalf("NewStorageStepExecutor() error = %v", err)
	}
	return executor
}

func TestStorageStepExecutorPreparesOwnedDataDirectory(t *testing.T) {
	volumes := &fakeVolumeRuntime{}
	quotas := &fakeQuotaRuntime{}
	executor := newStorageExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		volumes,
		quotas,
	)
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepPrepareData,
	})
	if err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if volumes.prepared == nil ||
		volumes.prepared.InstanceID != "ins-one" ||
		volumes.prepared.ProjectID != 20000 ||
		volumes.prepared.DataPath != "/srv/redroid/instances/ins-one/data" {
		t.Fatalf("prepared = %#v", volumes.prepared)
	}
	if volumes.validated != nil || quotas.applied != nil {
		t.Fatalf(
			"unexpected validate/apply: %#v %#v",
			volumes.validated,
			quotas.applied,
		)
	}
}

func TestStorageStepExecutorValidatesMarkerBeforeApplyingQuota(t *testing.T) {
	volumes := &fakeVolumeRuntime{}
	quotas := &fakeQuotaRuntime{}
	executor := newStorageExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		volumes,
		quotas,
	)
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepApplyQuota,
	})
	if err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if volumes.validated == nil || quotas.applied == nil {
		t.Fatalf(
			"validated=%#v applied=%#v",
			volumes.validated,
			quotas.applied,
		)
	}
	if quotas.applied.BlockHardBytes != 10<<30 ||
		quotas.applied.InodeHardLimit != 1_000_000 {
		t.Fatalf("quota spec = %#v", quotas.applied)
	}
}

func TestStorageStepExecutorDoesNotApplyQuotaAfterOwnershipFailure(t *testing.T) {
	volumes := &fakeVolumeRuntime{err: storage.ErrVolumeOwnership}
	quotas := &fakeQuotaRuntime{}
	executor := newStorageExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		volumes,
		quotas,
	)
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepApplyQuota,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "VOLUME_OWNERSHIP" ||
		executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
	if quotas.applied != nil {
		t.Fatalf("quota applied after ownership failure: %#v", quotas.applied)
	}
}

func TestStorageStepExecutorClassifiesQuotaFailureAsRetryable(t *testing.T) {
	executor := newStorageExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		&fakeVolumeRuntime{},
		&fakeQuotaRuntime{err: storage.ErrQuotaCommand},
	)
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepApplyQuota,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "QUOTA_APPLY_FAILED" ||
		!executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
}
