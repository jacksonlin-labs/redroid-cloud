package application

import (
	"context"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// fakeReaperLedger mirrors store.Repository, which still has
// DeferClaimedLeaseForGrace for leases an earlier Controller left in grace.
// The reaper must never call it: an expired lease is reclaimed, not deferred
// because the device looks busy (D11).
type fakeReaperLedger struct {
	t           *testing.T
	claim       domain.ClaimedLease
	claimErr    error
	scheduleErr error
	retried     bool
	retryAt     time.Time
	scheduled   bool
	operationID string
}

func (ledger *fakeReaperLedger) ClaimNextExpiredLease(
	context.Context,
	string,
	time.Time,
	time.Duration,
) (domain.ClaimedLease, error) {
	return ledger.claim, ledger.claimErr
}

func (ledger *fakeReaperLedger) DeferClaimedLeaseForGrace(
	context.Context,
	string,
	string,
	time.Time,
	time.Time,
) error {
	ledger.t.Fatal("reaper deferred an expired lease instead of reclaiming it")
	return nil
}

func (ledger *fakeReaperLedger) RetryClaimedLease(
	_ context.Context,
	_ string,
	_ string,
	_ string,
	retryAt time.Time,
	_ time.Time,
) error {
	ledger.retried = true
	ledger.retryAt = retryAt
	return nil
}

func (ledger *fakeReaperLedger) ScheduleClaimedLeaseReclaim(
	_ context.Context,
	_ domain.ClaimedLease,
	_ string,
	operationID string,
	_ time.Time,
) error {
	if ledger.scheduleErr != nil {
		return ledger.scheduleErr
	}
	ledger.scheduled = true
	ledger.operationID = operationID
	return nil
}

type fixedIDGenerator struct {
	id  string
	err error
}

func (generator fixedIDGenerator) NewID(string) (string, error) {
	return generator.id, generator.err
}

func testReaper(t *testing.T, ledger LeaseReaperLedger) *Reaper {
	t.Helper()
	reaper, err := NewReaper(
		ReaperConfig{
			ID:          "reaper-one",
			Lease:       time.Minute,
			BaseBackoff: 5 * time.Second,
			MaxBackoff:  time.Minute,
		},
		ledger,
		fixedIDGenerator{id: "op-reclaim"},
	)
	if err != nil {
		t.Fatalf("NewReaper() error = %v", err)
	}
	reaper.now = func() time.Time {
		return time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	}
	return reaper
}

func expiredLease(status domain.LeaseStatus, publish bool) domain.ClaimedLease {
	return domain.ClaimedLease{
		InstanceID:    "ins-one",
		ADBPort:       56000,
		Publish:       publish,
		ReclaimPolicy: domain.ReclaimResetThenStop,
		Status:        status,
	}
}

// A published instance whose lease expired while active is reclaimed on the
// first tick, exactly like an unpublished one: there is no usage query and
// no grace.
func TestReaperReclaimsAtExpiryWithoutQueryingUsage(t *testing.T) {
	for _, test := range []struct {
		name    string
		status  domain.LeaseStatus
		publish bool
	}{
		{"published active lease", domain.LeaseActive, true},
		{"unpublished active lease", domain.LeaseActive, false},
		{"grace left by an earlier controller", domain.LeaseGrace, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			ledger := &fakeReaperLedger{
				t:     t,
				claim: expiredLease(test.status, test.publish),
			}
			worked, err := testReaper(t, ledger).RunOnce(context.Background())
			if err != nil || !worked {
				t.Fatalf("RunOnce() worked=%t error=%v", worked, err)
			}
			if !ledger.scheduled || ledger.operationID != "op-reclaim" || ledger.retried {
				t.Fatalf(
					"scheduled=%t operation=%q retried=%t",
					ledger.scheduled,
					ledger.operationID,
					ledger.retried,
				)
			}
		})
	}
}

func TestReaperRetriesWhenReclaimCannotBeScheduled(t *testing.T) {
	claim := expiredLease(domain.LeaseActive, true)
	claim.ReaperAttempt = 2
	ledger := &fakeReaperLedger{
		t:           t,
		claim:       claim,
		scheduleErr: domain.ErrInstanceBusy,
	}
	reaper := testReaper(t, ledger)
	if _, err := reaper.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if ledger.scheduled ||
		!ledger.retried ||
		ledger.retryAt != reaper.now().Add(20*time.Second) {
		t.Fatalf(
			"scheduled=%t retried=%t retryAt=%s",
			ledger.scheduled,
			ledger.retried,
			ledger.retryAt,
		)
	}
}

func TestReaperReturnsIdle(t *testing.T) {
	reaper := testReaper(
		t,
		&fakeReaperLedger{t: t, claimErr: domain.ErrNoOperation},
	)
	worked, err := reaper.RunOnce(context.Background())
	if err != nil || worked {
		t.Fatalf("RunOnce() worked=%t error=%v", worked, err)
	}
}

func TestNewReaperRejectsInvalidConfig(t *testing.T) {
	valid := ReaperConfig{
		ID:          "reaper",
		Lease:       time.Minute,
		BaseBackoff: time.Second,
		MaxBackoff:  time.Minute,
	}
	for name, config := range map[string]ReaperConfig{
		"blank id":       {ID: " ", Lease: valid.Lease, BaseBackoff: valid.BaseBackoff, MaxBackoff: valid.MaxBackoff},
		"no lease":       {ID: valid.ID, BaseBackoff: valid.BaseBackoff, MaxBackoff: valid.MaxBackoff},
		"no backoff":     {ID: valid.ID, Lease: valid.Lease, MaxBackoff: valid.MaxBackoff},
		"max below base": {ID: valid.ID, Lease: valid.Lease, BaseBackoff: time.Minute, MaxBackoff: time.Second},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := NewReaper(
				config,
				&fakeReaperLedger{t: t},
				fixedIDGenerator{id: "op-one"},
			); err == nil {
				t.Fatal("NewReaper() accepted an invalid configuration")
			}
		})
	}
	if _, err := NewReaper(valid, nil, fixedIDGenerator{id: "op-one"}); err == nil {
		t.Fatal("NewReaper() accepted a nil ledger")
	}
}
