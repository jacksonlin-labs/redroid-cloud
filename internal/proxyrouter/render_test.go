package proxyrouter

import (
	"errors"
	"strings"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func testSettings() Settings {
	return Settings{
		Network: domain.InstanceNetworkPolicy{
			Name:    "redroid-net",
			Subnet:  "172.20.0.0/16",
			Gateway: "172.20.0.1",
			HostMin: 2,
			HostMax: 254,
		},
		RedirPort:          7892,
		DNSPort:            1053,
		FakeIPRange:        "198.18.0.0/16",
		ExternalController: "127.0.0.1:9900",
		Secret:             "0123456789abcdef",
		Nameservers:        []string{"223.5.5.5", "119.29.29.29"},
	}
}

func hongKongProfile() domain.ProxyProfile {
	return domain.ProxyProfile{
		ID:   "hk-cdp-7897",
		Mode: "http",
		Config: domain.ProxyConfig{
			Host: "192.168.10.102",
			Port: 7897,
		},
		Status: "enabled",
	}
}

func lineIndex(t *testing.T, rendered []byte, want string) int {
	t.Helper()
	for index, line := range strings.Split(string(rendered), "\n") {
		if strings.TrimSpace(line) == want {
			return index
		}
	}
	t.Fatalf("rendered config has no line %q:\n%s", want, rendered)
	return -1
}

// An address the Controller does not know about must be cut off, not let out
// direct. The whole point of the feature is that egress is decided here, so a
// gap in the rule list has to fail closed.
func TestRenderEndsInAFailClosedDefault(t *testing.T) {
	rendered, err := Render(testSettings(), domain.ProxyRouterState{})
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	lines := strings.Split(strings.TrimRight(string(rendered), "\n"), "\n")
	if last := strings.TrimSpace(lines[len(lines)-1]); last != "- MATCH,REJECT" {
		t.Fatalf("last rule = %q", last)
	}
}

func TestRenderRoutesEachInstanceIndependently(t *testing.T) {
	rendered, err := Render(testSettings(), domain.ProxyRouterState{
		Profiles: []domain.ProxyProfile{hongKongProfile()},
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2", ProxyProfileID: "hk-cdp-7897"},
			{InstanceID: "ins-b", ContainerIP: "172.20.0.3", ProxyProfileID: "none"},
			{InstanceID: "ins-c", ContainerIP: "172.20.0.4"},
		},
	})
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	proxied := lineIndex(t, rendered, "- SRC-IP-CIDR,172.20.0.2/32,hk-cdp-7897")
	lineIndex(t, rendered, "- SRC-IP-CIDR,172.20.0.3/32,DIRECT")
	lineIndex(t, rendered, "- SRC-IP-CIDR,172.20.0.4/32,DIRECT")
	if reject := lineIndex(t, rendered, "- MATCH,REJECT"); reject < proxied {
		t.Fatal("the fail-closed default shadows the instance rules")
	}
	if !strings.Contains(string(rendered), `- name: "hk-cdp-7897"`) {
		t.Fatalf("the referenced outbound is missing:\n%s", rendered)
	}
}

// A profile that is disabled, missing or of an unsupported mode must not
// degrade into a direct egress - that would silently do the opposite of what
// the instance asked for.
func TestRenderCutsOffInstancesWhoseProfileIsUnusable(t *testing.T) {
	disabled := hongKongProfile()
	disabled.Status = "disabled"
	rendered, err := Render(testSettings(), domain.ProxyRouterState{
		Profiles: []domain.ProxyProfile{disabled},
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2", ProxyProfileID: "hk-cdp-7897"},
			{InstanceID: "ins-c", ContainerIP: "172.20.0.4", ProxyProfileID: "gone"},
		},
	})
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	body := string(rendered)
	for _, address := range []string{"172.20.0.2", "172.20.0.4"} {
		if strings.Contains(body, "- SRC-IP-CIDR,"+address+"/32,") {
			t.Fatalf("%s still has an egress rule:\n%s", address, body)
		}
	}
	if !strings.Contains(body, "proxies:\n  []\n") {
		t.Fatalf("an unusable profile was rendered as an outbound:\n%s", body)
	}
}

// The bypass list is part of what a profile promises, so it has to survive the
// move off the Android proxy - and stay scoped to the instance that owns it.
func TestRenderScopesBypassHostsToTheOwningInstance(t *testing.T) {
	profile := hongKongProfile()
	profile.Config.BypassHosts = []string{"internal.example.com", "10.8.0.1"}
	rendered, err := Render(testSettings(), domain.ProxyRouterState{
		Profiles: []domain.ProxyProfile{profile},
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2", ProxyProfileID: "hk-cdp-7897"},
		},
	})
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	domainBypass := lineIndex(
		t,
		rendered,
		"- AND,((SRC-IP-CIDR,172.20.0.2/32),(DOMAIN-SUFFIX,internal.example.com)),DIRECT",
	)
	addressBypass := lineIndex(
		t,
		rendered,
		"- AND,((SRC-IP-CIDR,172.20.0.2/32),(IP-CIDR,10.8.0.1/32)),DIRECT",
	)
	main := lineIndex(t, rendered, "- SRC-IP-CIDR,172.20.0.2/32,hk-cdp-7897")
	if domainBypass > main || addressBypass > main {
		t.Fatal("bypass rules are shadowed by the instance's main rule")
	}
}

// Reloading costs every instance a config swap, so an unchanged state has to
// render byte-identical however the rows happened to come back.
func TestRenderIsDeterministic(t *testing.T) {
	settings := testSettings()
	forward := domain.ProxyRouterState{
		Profiles: []domain.ProxyProfile{hongKongProfile()},
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2", ProxyProfileID: "hk-cdp-7897"},
			{InstanceID: "ins-b", ContainerIP: "172.20.0.3"},
		},
	}
	reversed := domain.ProxyRouterState{
		Profiles: []domain.ProxyProfile{hongKongProfile()},
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-b", ContainerIP: "172.20.0.3"},
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2", ProxyProfileID: "hk-cdp-7897"},
		},
	}
	first, err := Render(settings, forward)
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	second, err := Render(settings, reversed)
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	if string(first) != string(second) {
		t.Fatalf("row order changed the rendering:\n%s\n---\n%s", first, second)
	}
}

// Two instances on one address means the routing key is ambiguous, which is
// exactly the cross-wiring the static allocation exists to prevent.
func TestRenderRejectsAmbiguousOrForeignAddresses(t *testing.T) {
	settings := testSettings()
	for name, assignments := range map[string][]domain.ProxyRouterAssignment{
		"duplicate": {
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2"},
			{InstanceID: "ins-b", ContainerIP: "172.20.0.2"},
		},
		"outside subnet": {
			{InstanceID: "ins-a", ContainerIP: "10.1.2.3"},
		},
		"gateway": {
			{InstanceID: "ins-a", ContainerIP: "172.20.0.1"},
		},
		"empty": {
			{InstanceID: "ins-a", ContainerIP: ""},
		},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := Render(settings, domain.ProxyRouterState{Assignments: assignments})
			if !errors.Is(err, domain.ErrInvalidProxyRouterState) {
				t.Fatalf("Render() error = %v", err)
			}
		})
	}
}

func TestRenderRejectsSettingsThatWouldMisdirectTraffic(t *testing.T) {
	for name, mutate := range map[string]func(*Settings){
		"no secret":        func(s *Settings) { s.Secret = "" },
		"colliding ports":  func(s *Settings) { s.DNSPort = s.RedirPort },
		"bad fake ip":      func(s *Settings) { s.FakeIPRange = "not-a-cidr" },
		"no nameserver":    func(s *Settings) { s.Nameservers = nil },
		"bad controller":   func(s *Settings) { s.ExternalController = "127.0.0.1" },
		"unsafe secret":    func(s *Settings) { s.Secret = "a\"b" },
		"gateway off-net":  func(s *Settings) { s.Network.Gateway = "10.0.0.1" },
		"unnamed network":  func(s *Settings) { s.Network.Name = "" },
		"inverted host ra": func(s *Settings) { s.Network.HostMin, s.Network.HostMax = 254, 2 },
	} {
		t.Run(name, func(t *testing.T) {
			settings := testSettings()
			mutate(&settings)
			if _, err := Render(settings, domain.ProxyRouterState{}); err == nil {
				t.Fatal("Render() accepted settings that would misdirect traffic")
			}
		})
	}
}

// A socks5 profile is dialled as socks5, and declares UDP support that an http
// outbound could never offer - that declaration is what a future UDP inbound
// depends on.
func TestRenderDialsSocks5ProfilesAsSocks5(t *testing.T) {
	rendered, err := Render(testSettings(), domain.ProxyRouterState{
		Profiles: []domain.ProxyProfile{
			hongKongProfile(),
			{
				ID:     "tw-194-1080",
				Mode:   "socks5",
				Config: domain.ProxyConfig{Host: "192.168.10.194", Port: 1080},
				Status: "enabled",
			},
		},
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2", ProxyProfileID: "hk-cdp-7897"},
			{InstanceID: "ins-b", ContainerIP: "172.20.0.3", ProxyProfileID: "tw-194-1080"},
		},
	})
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	body := string(rendered)
	if !strings.Contains(body, "- name: \"tw-194-1080\"\n    type: socks5\n"+
		"    server: \"192.168.10.194\"\n    port: 1080\n    udp: true\n") {
		t.Fatalf("socks5 outbound is wrong:\n%s", body)
	}
	if !strings.Contains(body, "- name: \"hk-cdp-7897\"\n    type: http\n") {
		t.Fatalf("http outbound is wrong:\n%s", body)
	}
	// Only socks5 may claim UDP.
	if strings.Count(body, "udp: true") != 1 {
		t.Fatalf("udp was declared on the wrong outbound:\n%s", body)
	}
	lineIndex(t, rendered, "- SRC-IP-CIDR,172.20.0.3/32,tw-194-1080")
}
