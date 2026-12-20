package domain

import (
	"errors"
	"fmt"
)

var (
	ErrInstanceState = errors.New("instance state does not allow this action")
	// ErrCleanupPending means a deleted instance still has quarantined data
	// that has not been cleaned, so its record cannot be purged yet.
	ErrCleanupPending          = errors.New("instance data cleanup has not finished")
	ErrPublicationNotConverged = errors.New("instance publication has not converged")
)

type InstanceState string

const (
	StateRequested    InstanceState = "requested"
	StateAllocated    InstanceState = "allocated"
	StateCreating     InstanceState = "creating"
	StateStarting     InstanceState = "starting"
	StateAndroidReady InstanceState = "android_ready"
	StateAvailable    InstanceState = "available"
	StateDraining     InstanceState = "draining"
	StateStopping     InstanceState = "stopping"
	StateStopped      InstanceState = "stopped"
	StateResetting    InstanceState = "resetting"
	StateRebuilding   InstanceState = "rebuilding"
	StateDeleting     InstanceState = "deleting"
	StateDeleted      InstanceState = "deleted"
	StateError        InstanceState = "error"
)

type DesiredState string

const (
	DesiredRunning DesiredState = "running"
	DesiredStopped DesiredState = "stopped"
	DesiredDeleted DesiredState = "deleted"
)

type HealthState string

const (
	HealthUnknown   HealthState = "unknown"
	HealthHealthy   HealthState = "healthy"
	HealthDegraded  HealthState = "degraded"
	HealthUnhealthy HealthState = "unhealthy"
	HealthError     HealthState = "error"
)

type PublicationState string

const (
	PublicationUnpublished PublicationState = "unpublished"
	PublicationPublishing  PublicationState = "publishing"
	PublicationPublished   PublicationState = "published"
)

func (state PublicationState) Valid() bool {
	return state == PublicationUnpublished ||
		state == PublicationPublishing ||
		state == PublicationPublished
}

var transitions = map[InstanceState]map[InstanceState]struct{}{
	StateRequested:    transitionSet(StateAllocated, StateDeleting, StateError),
	StateAllocated:    transitionSet(StateCreating, StateDeleting, StateError),
	StateCreating:     transitionSet(StateStarting, StateDeleting, StateError),
	StateStarting:     transitionSet(StateAndroidReady, StateStopping, StateDeleting, StateError),
	StateAndroidReady: transitionSet(StateAvailable, StateStopping, StateDeleting, StateError),
	StateAvailable:    transitionSet(StateDraining, StateStopping, StateResetting, StateRebuilding, StateDeleting, StateError),
	StateDraining:     transitionSet(StateStopping, StateResetting, StateRebuilding, StateDeleting, StateError),
	StateStopping:     transitionSet(StateStopped, StateDeleting, StateError),
	StateStopped:      transitionSet(StateStarting, StateResetting, StateRebuilding, StateDeleting, StateError),
	StateResetting:    transitionSet(StateStarting, StateStopped, StateDeleting, StateError),
	StateRebuilding:   transitionSet(StateStarting, StateStopped, StateDeleting, StateError),
	StateDeleting:     transitionSet(StateDeleted, StateError),
	StateDeleted:      transitionSet(),
	StateError:        transitionSet(StateStarting, StateStopping, StateResetting, StateRebuilding, StateDeleting),
}

func ValidateTransition(from, to InstanceState) error {
	if _, known := transitions[from]; !known {
		return fmt.Errorf("unknown instance state %q", from)
	}
	if _, known := transitions[to]; !known {
		return fmt.Errorf("unknown instance state %q", to)
	}
	if from == to {
		return nil
	}
	if _, ok := transitions[from][to]; ok {
		return nil
	}
	return fmt.Errorf("invalid instance transition %q -> %q", from, to)
}

func transitionSet(states ...InstanceState) map[InstanceState]struct{} {
	result := make(map[InstanceState]struct{}, len(states))
	for _, state := range states {
		result[state] = struct{}{}
	}
	return result
}
