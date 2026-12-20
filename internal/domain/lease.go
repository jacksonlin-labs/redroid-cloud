package domain

import (
	"errors"
	"time"
)

var (
	ErrLeaseNotFound   = errors.New("instance lease not found")
	ErrLeaseState      = errors.New("instance lease state does not allow this action")
	ErrReaperLeaseLost = errors.New("instance reaper lease is not owned by this worker")
	ErrInstanceBusy    = errors.New("instance already has an active operation")
)

type ReclaimPolicy string

const (
	ReclaimStop          ReclaimPolicy = "stop"
	ReclaimDelete        ReclaimPolicy = "delete"
	ReclaimResetThenStop ReclaimPolicy = "reset_then_stop"
)

func (policy ReclaimPolicy) Valid() bool {
	return policy == ReclaimStop ||
		policy == ReclaimDelete ||
		policy == ReclaimResetThenStop
}

type LeaseStatus string

const (
	LeaseActive     LeaseStatus = "active"
	LeaseGrace      LeaseStatus = "grace"
	LeaseReclaiming LeaseStatus = "reclaiming"
	LeaseReclaimed  LeaseStatus = "reclaimed"
)

type LeaseInput struct {
	InstanceID    string
	ExpiresAt     time.Time
	MaxExpiresAt  time.Time
	ReclaimPolicy ReclaimPolicy
	CreatedAt     time.Time
}

func (input LeaseInput) Validate() error {
	if !safeIdentifier.MatchString(input.InstanceID) ||
		input.CreatedAt.IsZero() ||
		!input.ExpiresAt.After(input.CreatedAt) ||
		input.MaxExpiresAt.Before(input.ExpiresAt) ||
		!input.ReclaimPolicy.Valid() {
		return errors.New("instance lease input is invalid")
	}
	return nil
}

type ClaimedLease struct {
	InstanceID       string
	ADBPort          int
	Publish          bool
	ExpiresAt        time.Time
	MaxExpiresAt     time.Time
	GraceUntil       time.Time
	ReclaimPolicy    ReclaimPolicy
	Status           LeaseStatus
	ReaperAttempt    int
	ReaperClaimCount int
	ReaperLeaseUntil time.Time
}
