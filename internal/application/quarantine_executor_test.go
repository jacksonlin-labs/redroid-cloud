package application

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type fakeQuarantineLedger struct {
	quarantine domain.Quarantine
	loadErr    error
	reserved   *domain.QuarantineInput
	moved      string
	rotated    string
	released   string
}

func (f *fakeQuarantineLedger) ReserveQuarantine(
	_ context.Context,
	input domain.QuarantineInput,
) (domain.Quarantine, error) {
	f.reserved = &input
	f.quarantine = domain.Quarantine{
		ID:             input.ID,
		OperationID:    input.OperationID,
		InstanceID:     input.InstanceID,
		SourceDataPath: input.SourceDataPath,
		QuarantinePath: "/srv/redroid/quarantine/" + input.InstanceID + "/" + input.OperationID,
		ProjectID:      input.ProjectID,
		Status:         domain.QuarantineReserved,
		RetentionUntil: input.RetentionUntil,
		CreatedAt:      input.CreatedAt,
	}
	f.loadErr = nil
	return f.quarantine, nil
}

func (f *fakeQuarantineLedger) LoadQuarantineByOperation(
	context.Context,
	string,
) (domain.Quarantine, error) {
	return f.quarantine, f.loadErr
}

func (f *fakeQuarantineLedger) MarkQuarantineMoved(
	_ context.Context,
	id string,
	_ time.Time,
) error {
	f.moved = id
	return nil
}

func (f *fakeQuarantineLedger) RotateProjectAllocation(
	_ context.Context,
	id string,
	_ int,
	_ int,
	_ time.Time,
) (int, error) {
	f.rotated = id
	return 20001, nil
}

func (f *fakeQuarantineLedger) ReleaseAllocationToQuarantine(
	_ context.Context,
	id string,
	_ time.Time,
) error {
	f.released = id
	return nil
}

type fakeQuarantineFilesystem struct {
	moved *storage.QuarantineSpec
	err   error
}

func (f *fakeQuarantineFilesystem) Move(spec storage.QuarantineSpec) error {
	f.moved = &spec
	return f.err
}

func newQuarantineExecutor(
	t *testing.T,
	ledger QuarantineLedger,
	filesystem QuarantineFilesystem,
) *QuarantineStepExecutor {
	t.Helper()
	executor, err := NewQuarantineStepExecutor(
		fakeExecutionSpecs{spec: validExecutionSpec()},
		ledger,
		filesystem,
		QuarantineExecutorPolicy{
			DataRoot:        "/srv/redroid/instances",
			QuarantineRoot:  "/srv/redroid/quarantine",
			ProjectIDMin:    20000,
			ProjectIDMax:    20099,
			ResetRetention:  4 * time.Hour,
			DeleteRetention: 24 * time.Hour,
		},
	)
	if err != nil {
		t.Fatalf("NewQuarantineStepExecutor() error = %v", err)
	}
	executor.now = func() time.Time {
		return time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	}
	return executor
}

func TestQuarantineStepExecutorReservesMovesAndMarksData(t *testing.T) {
	ledger := &fakeQuarantineLedger{loadErr: domain.ErrQuarantineNotFound}
	filesystem := &fakeQuarantineFilesystem{}
	executor := newQuarantineExecutor(t, ledger, filesystem)
	operation := domain.ClaimedOperation{
		ID:         "op-one",
		InstanceID: "ins-one",
		Type:       domain.OperationReset,
		Step:       domain.StepQuarantineData,
	}
	if err := executor.Execute(context.Background(), operation); err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if ledger.reserved == nil ||
		ledger.reserved.ProjectID != 20000 ||
		!ledger.reserved.RetentionUntil.Equal(
			executor.now().Add(4*time.Hour),
		) {
		t.Fatalf("reservation = %#v", ledger.reserved)
	}
	if filesystem.moved == nil ||
		filesystem.moved.QuarantinePath !=
			"/srv/redroid/quarantine/ins-one/op-one" ||
		ledger.moved != "q-op-one" {
		t.Fatalf(
			"filesystem=%#v moved=%q",
			filesystem.moved,
			ledger.moved,
		)
	}
}

func TestQuarantineStepExecutorCrashRetryReusesExistingRetention(t *testing.T) {
	createdAt := time.Date(2026, time.July, 25, 10, 0, 0, 0, time.UTC)
	ledger := &fakeQuarantineLedger{
		quarantine: domain.Quarantine{
			ID:             "q-op-one",
			OperationID:    "op-one",
			InstanceID:     "ins-one",
			SourceDataPath: "/srv/redroid/instances/ins-one/data",
			QuarantinePath: "/srv/redroid/quarantine/ins-one/op-one",
			ProjectID:      20000,
			Status:         domain.QuarantineReserved,
			CreatedAt:      createdAt,
			RetentionUntil: createdAt.Add(4 * time.Hour),
		},
	}
	filesystem := &fakeQuarantineFilesystem{}
	executor := newQuarantineExecutor(t, ledger, filesystem)
	if err := executor.Execute(context.Background(), domain.ClaimedOperation{
		ID:         "op-one",
		InstanceID: "ins-one",
		Type:       domain.OperationReset,
		Step:       domain.StepQuarantineData,
	}); err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if ledger.reserved != nil {
		t.Fatal("crash retry attempted a new reservation")
	}
	if ledger.moved != "q-op-one" {
		t.Fatalf("moved = %q", ledger.moved)
	}
}

func TestQuarantineStepExecutorRoutesRotationAndDeleteRelease(t *testing.T) {
	for _, test := range []struct {
		step domain.OperationStep
		get  func(*fakeQuarantineLedger) string
	}{
		{
			domain.StepRotateProjectID,
			func(ledger *fakeQuarantineLedger) string { return ledger.rotated },
		},
		{
			domain.StepReleaseAllocation,
			func(ledger *fakeQuarantineLedger) string { return ledger.released },
		},
	} {
		t.Run(string(test.step), func(t *testing.T) {
			ledger := &fakeQuarantineLedger{
				quarantine: domain.Quarantine{ID: "q-op-one"},
			}
			executor := newQuarantineExecutor(
				t,
				ledger,
				&fakeQuarantineFilesystem{},
			)
			if err := executor.Execute(context.Background(), domain.ClaimedOperation{
				ID:   "op-one",
				Step: test.step,
			}); err != nil {
				t.Fatalf("Execute() error = %v", err)
			}
			if got := test.get(ledger); got != "q-op-one" {
				t.Fatalf("routed quarantine ID = %q", got)
			}
		})
	}
}

func TestQuarantineStepExecutorClassifiesFilesystemIOAsRetryable(t *testing.T) {
	ledger := &fakeQuarantineLedger{loadErr: domain.ErrQuarantineNotFound}
	executor := newQuarantineExecutor(
		t,
		ledger,
		&fakeQuarantineFilesystem{err: storage.ErrQuarantineIO},
	)
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		ID:         "op-one",
		InstanceID: "ins-one",
		Type:       domain.OperationDelete,
		Step:       domain.StepQuarantineData,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "QUARANTINE_IO" ||
		!executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
	if ledger.moved != "" {
		t.Fatal("ledger marked moved after filesystem failure")
	}
}
