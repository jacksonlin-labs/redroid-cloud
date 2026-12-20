package domain

import (
	"errors"
	"fmt"
	"sort"
)

// ProxyRouterAssignment binds one instance's container IP to the egress it is
// supposed to use. The host proxy router routes purely on the source address,
// so this pair is the whole per-instance policy.
type ProxyRouterAssignment struct {
	InstanceID     string
	ContainerIP    string
	ProxyProfileID string
}

// Direct reports whether the instance should egress without a proxy. An empty
// profile ID and the built-in "none" profile mean the same thing.
func (assignment ProxyRouterAssignment) Direct() bool {
	return assignment.ProxyProfileID == "" || assignment.ProxyProfileID == "none"
}

// ProxyRouterState is everything the router config is rendered from.
type ProxyRouterState struct {
	Profiles    []ProxyProfile
	Assignments []ProxyRouterAssignment
}

var ErrInvalidProxyRouterState = errors.New("invalid proxy router state")

// Validate rejects a state that could not be rendered into a safe config.
//
// An assignment naming a profile that is missing, disabled or unsupported is not
// dropped silently: it stays in the state and renders as a rejected instance.
// Dropping it would leave the instance matching the fail-closed default anyway,
// but keeping it explicit is what makes the rendered config readable.
func (state ProxyRouterState) Validate(policy InstanceNetworkPolicy) error {
	if err := policy.Validate(); err != nil {
		return err
	}
	known := make(map[string]struct{}, len(state.Profiles))
	for _, profile := range state.Profiles {
		if err := profile.Validate(); err != nil {
			return fmt.Errorf(
				"%w: profile %q: %v",
				ErrInvalidProxyRouterState,
				profile.ID,
				err,
			)
		}
		if _, duplicate := known[profile.ID]; duplicate {
			return fmt.Errorf(
				"%w: duplicate profile %q",
				ErrInvalidProxyRouterState,
				profile.ID,
			)
		}
		known[profile.ID] = struct{}{}
	}
	seen := make(map[string]string, len(state.Assignments))
	for _, assignment := range state.Assignments {
		if !ValidIdentifier(assignment.InstanceID) {
			return fmt.Errorf(
				"%w: instance ID %q is invalid",
				ErrInvalidProxyRouterState,
				assignment.InstanceID,
			)
		}
		if !policy.Contains(assignment.ContainerIP) {
			return fmt.Errorf(
				"%w: %s is outside the managed subnet",
				ErrInvalidProxyRouterState,
				assignment.ContainerIP,
			)
		}
		if assignment.ContainerIP == policy.Gateway {
			return fmt.Errorf(
				"%w: %s is the gateway",
				ErrInvalidProxyRouterState,
				assignment.ContainerIP,
			)
		}
		if owner, taken := seen[assignment.ContainerIP]; taken {
			return fmt.Errorf(
				"%w: %s is claimed by both %s and %s",
				ErrInvalidProxyRouterState,
				assignment.ContainerIP,
				owner,
				assignment.InstanceID,
			)
		}
		seen[assignment.ContainerIP] = assignment.InstanceID
		if !assignment.Direct() && !ValidIdentifier(assignment.ProxyProfileID) {
			return fmt.Errorf(
				"%w: proxy profile %q is invalid",
				ErrInvalidProxyRouterState,
				assignment.ProxyProfileID,
			)
		}
	}
	return nil
}

// Normalized returns a copy with deterministic ordering so that an unchanged
// state always renders byte-identical and never triggers a pointless reload.
func (state ProxyRouterState) Normalized() ProxyRouterState {
	profiles := append([]ProxyProfile(nil), state.Profiles...)
	sort.Slice(profiles, func(i, j int) bool {
		return profiles[i].ID < profiles[j].ID
	})
	assignments := append([]ProxyRouterAssignment(nil), state.Assignments...)
	sort.Slice(assignments, func(i, j int) bool {
		return assignments[i].ContainerIP < assignments[j].ContainerIP
	})
	return ProxyRouterState{Profiles: profiles, Assignments: assignments}
}
