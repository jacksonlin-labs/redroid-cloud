package domain

import (
	"testing"
)

func TestCatalogValidationRejectsMutableImageAndUnsafeProxy(t *testing.T) {
	image := ImageCatalogEntry{
		ID:             "android-14",
		Name:           "Android 14 Pilot",
		AndroidRelease: "14",
		APILevel:       34,
		ImageDigest:    "redroid/redroid:14.0.0-latest",
		Architecture:   "amd64",
		Status:         "approved",
	}
	if err := image.Validate(); err == nil {
		t.Fatal("mutable image reference was accepted")
	}
	image.ImageDigest = "redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	if err := image.Validate(); err != nil {
		t.Fatalf("fixed image digest rejected: %v", err)
	}
	proxy := ProxyProfile{
		ID:     "none",
		Mode:   "none",
		Config: ProxyConfig{Host: "proxy.example.com"},
		Status: "enabled",
	}
	if err := proxy.Validate(); err == nil {
		t.Fatal("none proxy with configuration was accepted")
	}
}

func TestResourceProfileRequiresWholeCPUCoresAndDeviceProfile(t *testing.T) {
	profile := ResourceProfile{
		ID: "pixel-10", Name: "Pixel 10", CPUMillicores: 1500, MemoryBytes: 4294967296,
		MemorySwapBytes: 4294967296, PidsLimit: 4096,
		DiskBytes: 8589934592, InodeLimit: 1200000, Status: "approved",
		BootProfile: BootProfile{
			Width: 1080, Height: 2424, DPI: 420, FPS: 60, GPUMode: "guest",
		},
	}
	if err := profile.Validate(); err == nil {
		t.Fatal("fractional CPU core profile was accepted")
	}
	profile.CPUMillicores = 2000
	if err := profile.Validate(); err != nil {
		t.Fatalf("whole-core device profile rejected: %v", err)
	}
}

func TestCatalogNamesAreEditableLabelsNotIdentifiers(t *testing.T) {
	image := ImageCatalogEntry{
		ID: "android-14", Name: "  ", AndroidRelease: "14", APILevel: 34,
		ImageDigest:  "redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		Architecture: "amd64", Status: "approved",
	}
	if err := image.Validate(); err == nil {
		t.Fatal("blank image name was accepted")
	}
	image.Name = "Android 14 Pilot"
	if err := image.Validate(); err != nil {
		t.Fatalf("editable image name rejected: %v", err)
	}

	profile := ResourceProfile{
		ID: "pixel-10", Name: "Pixel 10", CPUMillicores: 2000,
		MemoryBytes: 4294967296, MemorySwapBytes: 4294967296,
		PidsLimit: 4096, DiskBytes: 8589934592, InodeLimit: 1200000,
		Status: "approved", BootProfile: BootProfile{
			Width: 1080, Height: 2424, DPI: 420, FPS: 60, GPUMode: "guest",
		},
	}
	if err := profile.Validate(); err != nil {
		t.Fatalf("editable hardware name rejected: %v", err)
	}
}

func TestProxyProfileValidationUsesSupportedFieldsAndEnabledState(t *testing.T) {
	tests := []struct {
		name    string
		profile ProxyProfile
		valid   bool
	}{
		{
			name: "http",
			profile: ProxyProfile{
				ID: "office", Mode: "http", Status: "enabled",
				Config: ProxyConfig{
					Host: "proxy.example.com", Port: 3128,
					BypassHosts: []string{"localhost", "*.internal.example.com"},
				},
			},
			valid: true,
		},
		{
			name: "socks5",
			profile: ProxyProfile{
				ID: "hk-socks", Mode: "socks5", Status: "enabled",
				Config: ProxyConfig{
					Host: "192.168.10.102", Port: 7897,
					BypassHosts: []string{"*.internal.example.com"},
				},
			},
			valid: true,
		},
		{
			name: "socks5 missing port",
			profile: ProxyProfile{
				ID: "broken-socks", Mode: "socks5", Status: "enabled",
				Config: ProxyConfig{Host: "192.168.10.102"},
			},
		},
		{
			name: "http missing port",
			profile: ProxyProfile{
				ID: "broken", Mode: "http", Status: "enabled",
				Config: ProxyConfig{Host: "proxy.example.com"},
			},
		},
		{
			// PAC was retired with ADR-014: a PAC file is an instruction for a
			// client to follow, and no client is in the path any more.
			name: "pac is no longer a mode",
			profile: ProxyProfile{
				ID: "automatic", Mode: "pac", Status: "enabled",
				Config: ProxyConfig{Host: "proxy.example.com", Port: 3128},
			},
		},
		{
			// The catalog stores no proxy credentials, so an upstream that
			// needs them cannot be expressed - and must not be smuggled in
			// through the host field.
			name: "credentials in the host",
			profile: ProxyProfile{
				ID: "broken-auth", Mode: "socks5", Status: "enabled",
				Config: ProxyConfig{Host: "user:pass@192.168.10.102", Port: 7897},
			},
		},
		{
			name: "legacy status",
			profile: ProxyProfile{
				ID: "legacy", Mode: "none", Status: "approved",
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := test.profile.Validate()
			if test.valid && err != nil {
				t.Fatalf("Validate() error = %v", err)
			}
			if !test.valid && err == nil {
				t.Fatal("Validate() accepted invalid proxy profile")
			}
		})
	}
}
