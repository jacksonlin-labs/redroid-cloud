package domain

import "testing"

func TestValidateTransitionAllowsLifecycleAndRecoveryPaths(t *testing.T) {
	for _, transition := range [][2]InstanceState{
		{StateRequested, StateAllocated},
		{StateStarting, StateAndroidReady},
		{StateAndroidReady, StateAvailable},
		{StateAvailable, StateStopping},
		{StateStopped, StateResetting},
		{StateResetting, StateStopped},
		{StateError, StateDeleting},
		{StateDeleted, StateDeleted},
	} {
		if err := ValidateTransition(transition[0], transition[1]); err != nil {
			t.Fatalf("transition %q -> %q rejected: %v", transition[0], transition[1], err)
		}
	}
}

func TestValidateTransitionRejectsUnsafeStateJumps(t *testing.T) {
	for _, transition := range [][2]InstanceState{
		{StateRequested, StateAvailable},
		{StateCreating, StateDeleted},
		{StateStopped, StateAvailable},
		{StateDeleted, StateStarting},
	} {
		if err := ValidateTransition(transition[0], transition[1]); err == nil {
			t.Fatalf("transition %q -> %q accepted", transition[0], transition[1])
		}
	}
	if err := ValidateTransition("unknown", "unknown"); err == nil {
		t.Fatal("unknown self-transition accepted")
	}
}

func TestPublicationStateValidation(t *testing.T) {
	for _, state := range []PublicationState{
		PublicationUnpublished,
		PublicationPublishing,
		PublicationPublished,
	} {
		if !state.Valid() {
			t.Fatalf("publication state %q is invalid", state)
		}
	}
	if PublicationState("arbitrary").Valid() {
		t.Fatal("arbitrary publication state is valid")
	}
}
