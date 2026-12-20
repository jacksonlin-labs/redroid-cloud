package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type QuarantineCleanupLedger interface {
	ClaimNextQuarantineCleanup(
		context.Context,
		string,
		time.Time,
		time.Duration,
	) (domain.Quarantine, error)
	CompleteClaimedQuarantineCleanup(
		context.Context,
		string,
		string,
		time.Time,
	) error
	FailClaimedQuarantineCleanup(
		context.Context,
		string,
		string,
		domain.StepFailure,
		time.Time,
		time.Time,
	) error
}

type QuarantineCleanupFilesystem interface {
	Cleanup(storage.QuarantineSpec) error
}

type QuarantineQuotaReleaser interface {
	Release(context.Context, int) error
}

type QuarantineCleanupService struct {
	id          string
	ledger      QuarantineCleanupLedger
	filesystem  QuarantineCleanupFilesystem
	quotas      QuarantineQuotaReleaser
	lease       time.Duration
	baseBackoff time.Duration
	maxBackoff  time.Duration
	now         func() time.Time
}

type QuarantineCleanupConfig struct {
	ID          string
	Lease       time.Duration
	BaseBackoff time.Duration
	MaxBackoff  time.Duration
}

func NewQuarantineCleanupService(
	config QuarantineCleanupConfig,
	ledger QuarantineCleanupLedger,
	filesystem QuarantineCleanupFilesystem,
	quotas QuarantineQuotaReleaser,
) (*QuarantineCleanupService, error) {
	if ledger == nil || filesystem == nil || quotas == nil {
		return nil, errors.New("quarantine cleanup dependencies are required")
	}
	config.ID = strings.TrimSpace(config.ID)
	if config.ID == "" ||
		config.Lease <= 0 ||
		config.BaseBackoff <= 0 ||
		config.MaxBackoff < config.BaseBackoff {
		return nil, errors.New("quarantine cleanup config is invalid")
	}
	return &QuarantineCleanupService{
		id:          config.ID,
		ledger:      ledger,
		filesystem:  filesystem,
		quotas:      quotas,
		lease:       config.Lease,
		baseBackoff: config.BaseBackoff,
		maxBackoff:  config.MaxBackoff,
		now:         time.Now,
	}, nil
}

func (s *QuarantineCleanupService) RunOnce(
	ctx context.Context,
) (bool, error) {
	now := s.now().UTC()
	quarantine, err := s.ledger.ClaimNextQuarantineCleanup(
		ctx,
		s.id,
		now,
		s.lease,
	)
	if errors.Is(err, domain.ErrNoQuarantineCleanup) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("claim quarantine cleanup: %w", err)
	}
	executionErr := s.execute(ctx, quarantine)
	completedAt := s.now().UTC()
	if executionErr != nil {
		if ctx.Err() != nil {
			return true, ctx.Err()
		}
		failure := classifyExecutionError(executionErr)
		retryAt := completedAt.Add(s.backoff(quarantine.CleanupAttempt))
		if err := s.ledger.FailClaimedQuarantineCleanup(
			ctx,
			quarantine.ID,
			s.id,
			failure,
			retryAt,
			completedAt,
		); err != nil {
			return true, fmt.Errorf("record quarantine cleanup failure: %w", err)
		}
		return true, nil
	}
	if err := s.ledger.CompleteClaimedQuarantineCleanup(
		ctx,
		quarantine.ID,
		s.id,
		completedAt,
	); err != nil {
		return true, fmt.Errorf("complete quarantine cleanup: %w", err)
	}
	return true, nil
}

func (s *QuarantineCleanupService) execute(
	ctx context.Context,
	quarantine domain.Quarantine,
) error {
	spec := storage.QuarantineSpec{
		VolumeSpec: storage.VolumeSpec{
			InstanceID: quarantine.InstanceID,
			DataPath:   quarantine.SourceDataPath,
			ProjectID:  quarantine.ProjectID,
		},
		OperationID:    quarantine.OperationID,
		QuarantinePath: quarantine.QuarantinePath,
	}
	if err := s.filesystem.Cleanup(spec); err != nil {
		return classifyQuarantineExecutionError(err)
	}
	if err := s.quotas.Release(ctx, quarantine.ProjectID); err != nil {
		retryable := errors.Is(err, storage.ErrQuotaCommand)
		code := "QUOTA_RELEASE_FAILED"
		if errors.Is(err, storage.ErrInvalidQuotaSpec) {
			code = "QUOTA_SPEC_INVALID"
			retryable = false
		}
		return &ExecutionError{
			Code:      code,
			Retryable: retryable,
			Err:       err,
		}
	}
	return nil
}

func (s *QuarantineCleanupService) backoff(previousFailures int) time.Duration {
	delay := s.baseBackoff
	for range max(previousFailures, 0) {
		if delay >= s.maxBackoff || delay > s.maxBackoff/2 {
			return s.maxBackoff
		}
		delay *= 2
	}
	return delay
}
