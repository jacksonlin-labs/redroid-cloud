package domain

import "testing"

func testNetwork() InstanceNetworkPolicy {
	return InstanceNetworkPolicy{
		Name:    "redroid-net",
		Subnet:  "172.20.0.0/16",
		Gateway: "172.20.0.1",
		HostMin: 2,
		HostMax: 254,
	}
}

func TestContainerIPWalksTheSubnetFromItsBase(t *testing.T) {
	policy := testNetwork()
	for offset, want := range map[int]string{
		2:     "172.20.0.2",
		254:   "172.20.0.254",
		255:   "172.20.0.255",
		256:   "172.20.1.0",
		65534: "172.20.255.254",
	} {
		got, err := policy.ContainerIP(offset)
		if err != nil {
			t.Fatalf("ContainerIP(%d) error = %v", offset, err)
		}
		if got != want {
			t.Fatalf("ContainerIP(%d) = %q, want %q", offset, got, want)
		}
	}
}

// The broadcast and network addresses are not usable, and an offset past the
// mask would silently wrap into a neighbouring subnet.
func TestContainerIPRejectsOffsetsOutsideTheSubnet(t *testing.T) {
	policy := testNetwork()
	for _, offset := range []int{0, -1, 65535, 65536, 1 << 20} {
		if _, err := policy.ContainerIP(offset); err == nil {
			t.Fatalf("ContainerIP(%d) was accepted", offset)
		}
	}
}

func TestContainsOnlyAcceptsManagedAddresses(t *testing.T) {
	policy := testNetwork()
	for address, want := range map[string]bool{
		"172.20.0.2":   true,
		"172.20.255.9": true,
		"172.21.0.2":   false,
		"10.0.0.2":     false,
		"":             false,
		"not-an-ip":    false,
		"::1":          false,
	} {
		if got := policy.Contains(address); got != want {
			t.Fatalf("Contains(%q) = %v, want %v", address, got, want)
		}
	}
}

func TestNetworkPolicyValidationRejectsUnusableConfigurations(t *testing.T) {
	for name, mutate := range map[string]func(*InstanceNetworkPolicy){
		"no name":          func(p *InstanceNetworkPolicy) { p.Name = "" },
		"unsafe name":      func(p *InstanceNetworkPolicy) { p.Name = "redroid net" },
		"bad subnet":       func(p *InstanceNetworkPolicy) { p.Subnet = "172.20.0.0" },
		"v6 subnet":        func(p *InstanceNetworkPolicy) { p.Subnet = "fd00::/64" },
		"gateway off-net":  func(p *InstanceNetworkPolicy) { p.Gateway = "10.0.0.1" },
		"no gateway":       func(p *InstanceNetworkPolicy) { p.Gateway = "" },
		"inverted range":   func(p *InstanceNetworkPolicy) { p.HostMin, p.HostMax = 254, 2 },
		"zero offset":      func(p *InstanceNetworkPolicy) { p.HostMin = 0 },
		"range hits gw":    func(p *InstanceNetworkPolicy) { p.HostMin = 1 },
		"range off-subnet": func(p *InstanceNetworkPolicy) { p.HostMax = 1 << 20 },
	} {
		t.Run(name, func(t *testing.T) {
			policy := testNetwork()
			mutate(&policy)
			if err := policy.Validate(); err == nil {
				t.Fatal("Validate() accepted an unusable network policy")
			}
		})
	}
	if err := testNetwork().Validate(); err != nil {
		t.Fatalf("valid policy rejected: %v", err)
	}
}
