package domain

import (
	"errors"
	"fmt"
	"net/netip"
)

// InstanceNetworkPolicy describes the dedicated Docker network every managed
// instance runs on.
//
// Instances used to land on Docker's default bridge with a dynamic address.
// Egress policy is now decided by the host proxy router keyed on the container's
// source IP, so the address has to be stable for the instance's whole life, and
// the subnet has to contain nothing but managed instances - that is what lets
// the router reject an unknown source instead of letting it out directly.
type InstanceNetworkPolicy struct {
	Name    string
	Subnet  string
	Gateway string
	HostMin int
	HostMax int
}

var ErrInvalidNetworkPolicy = errors.New("invalid instance network policy")

func (policy InstanceNetworkPolicy) Validate() error {
	if !ValidIdentifier(policy.Name) {
		return fmt.Errorf("%w: network name is invalid", ErrInvalidNetworkPolicy)
	}
	prefix, err := policy.prefix()
	if err != nil {
		return err
	}
	gateway, err := netip.ParseAddr(policy.Gateway)
	if err != nil || !gateway.Is4() || !prefix.Contains(gateway) {
		return fmt.Errorf("%w: gateway is not inside the subnet", ErrInvalidNetworkPolicy)
	}
	if policy.HostMin < 1 || policy.HostMax < policy.HostMin {
		return fmt.Errorf("%w: host range is invalid", ErrInvalidNetworkPolicy)
	}
	highest, err := policy.ContainerIP(policy.HostMax)
	if err != nil {
		return err
	}
	if highest == policy.Gateway {
		return fmt.Errorf("%w: host range covers the gateway", ErrInvalidNetworkPolicy)
	}
	lowest, err := policy.ContainerIP(policy.HostMin)
	if err != nil {
		return err
	}
	if lowest == policy.Gateway {
		return fmt.Errorf("%w: host range covers the gateway", ErrInvalidNetworkPolicy)
	}
	return nil
}

// ContainerIP turns an allocation offset into the address handed to Docker.
// Offsets, not addresses, are what the allocator scans, so that the existing
// "walk the range until something is free" logic carries over unchanged.
func (policy InstanceNetworkPolicy) ContainerIP(offset int) (string, error) {
	prefix, err := policy.prefix()
	if err != nil {
		return "", err
	}
	if offset < 1 {
		return "", fmt.Errorf("%w: host offset is invalid", ErrInvalidNetworkPolicy)
	}
	base := prefix.Masked().Addr().As4()
	value := uint32(base[0])<<24 | uint32(base[1])<<16 |
		uint32(base[2])<<8 | uint32(base[3])
	size := uint32(1) << uint(32-prefix.Bits())
	// The network and broadcast addresses are never usable.
	if uint32(offset) >= size-1 {
		return "", fmt.Errorf("%w: host offset is outside the subnet", ErrInvalidNetworkPolicy)
	}
	value += uint32(offset)
	address := netip.AddrFrom4([4]byte{
		byte(value >> 24),
		byte(value >> 16),
		byte(value >> 8),
		byte(value),
	})
	return address.String(), nil
}

// Contains reports whether an address belongs to the managed subnet. The router
// treats everything in the subnet as a managed instance, so anything outside it
// must never be written into a routing rule.
func (policy InstanceNetworkPolicy) Contains(address string) bool {
	prefix, err := policy.prefix()
	if err != nil {
		return false
	}
	parsed, err := netip.ParseAddr(address)
	if err != nil || !parsed.Is4() {
		return false
	}
	return prefix.Contains(parsed)
}

func (policy InstanceNetworkPolicy) prefix() (netip.Prefix, error) {
	prefix, err := netip.ParsePrefix(policy.Subnet)
	if err != nil || !prefix.Addr().Is4() {
		return netip.Prefix{}, fmt.Errorf(
			"%w: subnet must be an IPv4 CIDR",
			ErrInvalidNetworkPolicy,
		)
	}
	return prefix, nil
}
