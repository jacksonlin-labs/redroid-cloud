package application

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type fakeCleanupLedger struct {
	quarantine domain.Quarantine
	findErr    error
	completed  bool
	failed     bool
	failure    domain.StepFailure
	retryAt    time.Time
}

func (f *fakeCleanupLedger) ClaimNextQuarantineCleanup(
	_ context.Context,
	_ string,
	_ time.Time,
	_ time.Duration,
) (domain.Quarantine, error) {
	f.quarantine.Status = domain.QuarantineCleaning
	return f.quarantine, f.findErr
}

func (f *fakeCleanupLedger) CompleteClaimedQuarantineCleanup(
	_ context.Context,
	_ string,
	_ string,
	_ time.Time,
) error {
	f.completed = true
	return nil
}

func (f *fakeCleanupLedger) FailClaimedQuarantineCleanup(
	_ context.Context,
	_ string,
	_ string,
	failure domain.StepFailure,
	retryAt time.Time,
	_ time.Time,
) error {
	f.failed = true
	f.failure = failure
	f.retryAt = retryAt
	return nil
}

type fakeCleanupFilesystem struct {
	cleaned bool
	err     error
}

func (f *fakeCleanupFilesystem) Cleanup(storage.QuarantineSpec) error {
	f.cleaned = true
	return f.err
}

type fakeQuotaReleaser struct {
	released int
	err      error
}

func (f *fakeQuotaReleaser) Release(
	_ context.Context,
	projectID int,
) error {
	f.released = projectID
	return f.err
}

func cleanupQuarantine(status domain.QuarantineStatus) domain.Quarantine {
	return domain.Quarantine{
		ID:                 "q-one",
		OperationID:        "op-one",
		InstanceID:         "ins-one",
		SourceDataPath:     "/srv/redroid/instances/ins-one/data",
		QuarantinePath:     "/srv/redroid/quarantine/ins-one/op-one",
		ProjectID:          20000,
		Status:             status,
		CleanupMaxAttempts: 5,
	}
}

func newCleanupService(
	t *testing.T,
	ledger QuarantineCleanupLedger,
	filesystem QuarantineCleanupFilesystem,
	quotas QuarantineQuotaReleaser,
) *QuarantineCleanupService {
	t.Helper()
	service, err := NewQuarantineCleanupService(
		QuarantineCleanupConfig{
			ID:          "cleanup-1",
			Lease:       time.Minute,
			BaseBackoff: 5 * time.Second,
			MaxBackoff:  time.Minute,
		},
		ledger,
		filesystem,
		quotas,
	)
	if err != nil {
		t.Fatalf("NewQuarantineCleanupService() error = %v", err)
	}
	service.now = func() time.Time {
		return time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	}
	return service
}

func TestQuarantineCleanupServiceRunsTwoPhaseCleanup(t *testing.T) {
	ledger := &fakeCleanupLedger{
		quarantine: cleanupQuarantine(domain.QuarantineMoved),
	}
	filesystem := &fakeCleanupFilesystem{}
	quotas := &fakeQuotaReleaser{}
	service := newCleanupService(t, ledger, filesystem, quotas)
	worked, err := service.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if !worked ||
		!filesystem.cleaned ||
		quotas.released != 20000 ||
		!ledger.completed {
		t.Fatalf(
			"worked=%t cleaned=%t released=%d completed=%t",
			worked,
			filesystem.cleaned,
			quotas.released,
			ledger.completed,
		)
	}
}

func TestQuarantineCleanupServiceResumesCleaningAfterCrash(t *testing.T) {
	ledger := &fakeCleanupLedger{
		quarantine: cleanupQuarantine(domain.QuarantineCleaning),
	}
	filesystem := &fakeCleanupFilesystem{}
	quotas := &fakeQuotaReleaser{}
	service := newCleanupService(t, ledger, filesystem, quotas)
	if _, err := service.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if !filesystem.cleaned || !ledger.completed {
		t.Fatalf(
			"cleaned=%t completed=%t",
			filesystem.cleaned,
			ledger.completed,
		)
	}
}

func TestQuarantineCleanupServiceStopsBeforeQuotaOnFilesystemFailure(t *testing.T) {
	ledger := &fakeCleanupLedger{
		quarantine: cleanupQuarantine(domain.QuarantineCleaning),
	}
	filesystem := &fakeCleanupFilesystem{err: storage.ErrQuarantineIO}
	quotas := &fakeQuotaReleaser{}
	service := newCleanupService(t, ledger, filesystem, quotas)
	worked, err := service.RunOnce(context.Background())
	if !worked || err != nil {
		t.Fatalf("worked=%t error=%#v", worked, err)
	}
	if quotas.released != 0 ||
		ledger.completed ||
		!ledger.failed ||
		ledger.failure.Code != "QUARANTINE_IO" ||
		!ledger.failure.Retryable ||
		!ledger.retryAt.Equal(service.now().Add(5*time.Second)) {
		t.Fatal("cleanup advanced after filesystem failure")
	}
}

func TestQuarantineCleanupServiceReturnsIdleWhenNothingIsDue(t *testing.T) {
	service := newCleanupService(
		t,
		&fakeCleanupLedger{findErr: domain.ErrNoQuarantineCleanup},
		&fakeCleanupFilesystem{},
		&fakeQuotaReleaser{},
	)
	worked, err := service.RunOnce(context.Background())
	if err != nil || worked {
		t.Fatalf("worked=%t error=%v", worked, err)
	}
}

func TestQuarantineCleanupServiceRetriesQuotaReleaseBeforeCompleting(t *testing.T) {
	ledger := &fakeCleanupLedger{
		quarantine: cleanupQuarantine(domain.QuarantineCleaning),
	}
	service := newCleanupService(
		t,
		ledger,
		&fakeCleanupFilesystem{},
		&fakeQuotaReleaser{err: storage.ErrQuotaCommand},
	)
	worked, err := service.RunOnce(context.Background())
	if !worked || err != nil {
		t.Fatalf("worked=%t error=%#v", worked, err)
	}
	if ledger.completed ||
		!ledger.failed ||
		ledger.failure.Code != "QUOTA_RELEASE_FAILED" ||
		!ledger.failure.Retryable {
		t.Fatal("ledger completed after quota release failure")
	}
}

func TestQuarantineCleanupServiceCapsExponentialBackoff(t *testing.T) {
	quarantine := cleanupQuarantine(domain.QuarantineCleaning)
	quarantine.CleanupAttempt = 4
	ledger := &fakeCleanupLedger{quarantine: quarantine}
	service := newCleanupService(
		t,
		ledger,
		&fakeCleanupFilesystem{err: storage.ErrQuarantineIO},
		&fakeQuotaReleaser{},
	)
	if _, err := service.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if !ledger.retryAt.Equal(service.now().Add(time.Minute)) {
		t.Fatalf("retryAt = %s", ledger.retryAt)
	}
}

func TestQuarantineCleanupServiceLeavesLeaseOnParentCancellation(t *testing.T) {
	ledger := &fakeCleanupLedger{
		quarantine: cleanupQuarantine(domain.QuarantineCleaning),
	}
	service := newCleanupService(
		t,
		ledger,
		&fakeCleanupFilesystem{err: storage.ErrQuarantineIO},
		&fakeQuotaReleaser{},
	)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	worked, err := service.RunOnce(ctx)
	if !worked || !errors.Is(err, context.Canceled) {
		t.Fatalf("worked=%t error=%v", worked, err)
	}
	if ledger.failed || ledger.completed {
		t.Fatal("canceled worker committed a terminal cleanup result")
	}
}

func TestNewQuarantineCleanupServiceRejectsInvalidConfig(t *testing.T) {
	_, err := NewQuarantineCleanupService(
		QuarantineCleanupConfig{
			ID:          " ",
			Lease:       time.Minute,
			BaseBackoff: time.Second,
			MaxBackoff:  time.Minute,
		},
		&fakeCleanupLedger{},
		&fakeCleanupFilesystem{},
		&fakeQuotaReleaser{},
	)
	if err == nil {
		t.Fatal("blank cleanup worker ID was accepted")
	}
}
