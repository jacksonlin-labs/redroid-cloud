package domain

import "time"

type ReconcileCandidate struct {
	InstanceID    string
	DesiredState  DesiredState
	ObservedState InstanceState
	UpdatedAt     time.Time
	// LastOperation is the instance's most recent operation, if any. The
	// reconciler uses it to back off from an action that just failed instead
	// of scheduling it again on every pass.
	LastOperation *ReconcileLastOperation
}

type ReconcileLastOperation struct {
	Type      OperationType
	Status    OperationStatus
	ErrorCode string
	UpdatedAt time.Time
}
