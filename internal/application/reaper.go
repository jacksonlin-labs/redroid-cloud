package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type LeaseReaperLedger interface {
	ClaimNextExpiredLease(
		context.Context,
		string,
		time.Time,
		time.Duration,
	) (domain.ClaimedLease, error)
	RetryClaimedLease(
		context.Context,
		string,
		string,
		string,
		time.Time,
		time.Time,
	) error
	ScheduleClaimedLeaseReclaim(
		context.Context,
		domain.ClaimedLease,
		string,
		string,
		time.Time,
	) error
}

type ReaperConfig struct {
	ID          string
	Lease       time.Duration
	BaseBackoff time.Duration
	MaxBackoff  time.Duration
}

// Reaper reclaims every expired lease as soon as it expires. It does not ask
// whether the device is in use: the platform renews the lease of an instance
// with an active control session before it expires, bounded by leaseMaxAt
// (ADR-021 §七, D11). A lease left in grace by an earlier Controller is
// reclaimed when that grace ends.
type Reaper struct {
	id          string
	ledger      LeaseReaperLedger
	ids         IDGenerator
	lease       time.Duration
	baseBackoff time.Duration
	maxBackoff  time.Duration
	now         func() time.Time
}

func NewReaper(
	config ReaperConfig,
	ledger LeaseReaperLedger,
	ids IDGenerator,
) (*Reaper, error) {
	config.ID = strings.TrimSpace(config.ID)
	if config.ID == "" ||
		ledger == nil ||
		ids == nil ||
		config.Lease <= 0 ||
		config.BaseBackoff <= 0 ||
		config.MaxBackoff < config.BaseBackoff {
		return nil, errors.New("reaper configuration is invalid")
	}
	return &Reaper{
		id:          config.ID,
		ledger:      ledger,
		ids:         ids,
		lease:       config.Lease,
		baseBackoff: config.BaseBackoff,
		maxBackoff:  config.MaxBackoff,
		now:         time.Now,
	}, nil
}

func (reaper *Reaper) RunOnce(ctx context.Context) (bool, error) {
	claimedAt := reaper.now().UTC()
	claim, err := reaper.ledger.ClaimNextExpiredLease(
		ctx,
		reaper.id,
		claimedAt,
		reaper.lease,
	)
	if errors.Is(err, domain.ErrNoOperation) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("claim expired instance lease: %w", err)
	}
	operationID, err := reaper.ids.NewID("op")
	if err != nil {
		return true, reaper.retry(ctx, claim, err)
	}
	if err := reaper.ledger.ScheduleClaimedLeaseReclaim(
		ctx,
		claim,
		reaper.id,
		operationID,
		claimedAt,
	); err != nil {
		if ctx.Err() != nil {
			return true, ctx.Err()
		}
		return true, reaper.retry(ctx, claim, err)
	}
	return true, nil
}

func (reaper *Reaper) retry(
	ctx context.Context,
	claim domain.ClaimedLease,
	failure error,
) error {
	now := reaper.now().UTC()
	retryAt := now.Add(reaper.backoff(claim.ReaperAttempt))
	if err := reaper.ledger.RetryClaimedLease(
		ctx,
		claim.InstanceID,
		reaper.id,
		failure.Error(),
		retryAt,
		now,
	); err != nil {
		return fmt.Errorf("record lease reaper retry: %w", err)
	}
	return nil
}

func (reaper *Reaper) backoff(previousFailures int) time.Duration {
	delay := reaper.baseBackoff
	for range max(previousFailures, 0) {
		if delay >= reaper.maxBackoff || delay > reaper.maxBackoff/2 {
			return reaper.maxBackoff
		}
		delay *= 2
	}
	return delay
}
