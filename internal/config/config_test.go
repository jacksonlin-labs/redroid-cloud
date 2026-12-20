package config

import (
	"os"
	"testing"
	"time"
)

func TestLoadDefaults(t *testing.T) {
	for _, name := range []string{
		"REDROID_CONTROLLER_OBSERVATION_ONLY",
		"REDROID_CONTROLLER_LISTEN_ADDR",
		"REDROID_CONTROLLER_DATABASE_PATH",
		"REDROID_CONTROLLER_DOCKER_SOCKET",
		"REDROID_CONTROLLER_DOCKER_API_VERSION",
		"REDROID_CONTROLLER_SHUTDOWN_TIMEOUT",
		"REDROID_CONTROLLER_RECONCILE_INTERVAL",
		"REDROID_CONTROLLER_HISTORY_RETENTION",
	} {
		unsetEnv(t, name)
	}

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}

	if cfg.ListenAddress != defaultListenAddress {
		t.Fatalf("ListenAddress = %q", cfg.ListenAddress)
	}
	if cfg.ShutdownTimeout != 15*time.Second {
		t.Fatalf("ShutdownTimeout = %s", cfg.ShutdownTimeout)
	}
	if cfg.DockerAPIVersion != defaultDockerAPIVersion {
		t.Fatalf("DockerAPIVersion = %q", cfg.DockerAPIVersion)
	}
	if cfg.ReconcileInterval != 30*time.Second {
		t.Fatalf("ReconcileInterval = %s", cfg.ReconcileInterval)
	}
	if cfg.HistoryRetention != 1000 {
		t.Fatalf("HistoryRetention = %d", cfg.HistoryRetention)
	}
}

func TestLoadRejectsWriteMode(t *testing.T) {
	t.Setenv("REDROID_CONTROLLER_OBSERVATION_ONLY", "false")

	if _, err := Load(); err == nil {
		t.Fatal("Load() accepted write mode")
	}
}

func TestLoadRejectsInvalidDockerAPIVersion(t *testing.T) {
	t.Setenv("REDROID_CONTROLLER_OBSERVATION_ONLY", "true")
	t.Setenv("REDROID_CONTROLLER_DOCKER_API_VERSION", "latest")

	if _, err := Load(); err == nil {
		t.Fatal("Load() accepted invalid Docker API version")
	}
}

func TestLoadRejectsInvalidHistoryRetention(t *testing.T) {
	t.Setenv("REDROID_CONTROLLER_OBSERVATION_ONLY", "true")
	t.Setenv("REDROID_CONTROLLER_HISTORY_RETENTION", "0")

	if _, err := Load(); err == nil {
		t.Fatal("Load() accepted invalid history retention")
	}
}

func TestLoadAcceptsExplicitMutationConfiguration(t *testing.T) {
	setMutationEnv(t)
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.ObservationOnly ||
		!cfg.Mutation.Enabled ||
		cfg.Mutation.ProbeADBPort != 5039 ||
		cfg.Mutation.ProviderADBPort != 5038 ||
		cfg.Mutation.QuotaHelperSocket != "/run/redroid-controller/quota.sock" ||
		!cfg.Mutation.PublicationEnabled ||
		cfg.Mutation.PublicationTimeout != 90*time.Second ||
		cfg.Mutation.PublicationPollInterval != 3*time.Second ||
		cfg.Mutation.DefaultTTL != 2*time.Hour ||
		cfg.Mutation.ReclaimPolicy != "reset_then_stop" ||
		!cfg.Mutation.Capacity.Enabled {
		t.Fatalf("mutation config = %#v", cfg.Mutation)
	}
}

// The provider adb server is the only device data plane, so publication is on
// and its timing has defaults: a controller.env that never named these keys
// keeps publishing.
func TestLoadPublicationDefaults(t *testing.T) {
	setMutationEnv(t)
	for _, name := range []string{
		"REDROID_CONTROLLER_PUBLICATION_ENABLED",
		"REDROID_CONTROLLER_PUBLICATION_TIMEOUT",
		"REDROID_CONTROLLER_PUBLICATION_POLL_INTERVAL",
	} {
		unsetEnv(t, name)
	}
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if !cfg.Mutation.PublicationEnabled ||
		cfg.Mutation.PublicationTimeout != time.Minute ||
		cfg.Mutation.PublicationPollInterval != 2*time.Second {
		t.Fatalf("publication config = %t %s %s",
			cfg.Mutation.PublicationEnabled,
			cfg.Mutation.PublicationTimeout,
			cfg.Mutation.PublicationPollInterval,
		)
	}
	t.Setenv("REDROID_CONTROLLER_PUBLICATION_ENABLED", "false")
	cfg, err = Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.Mutation.PublicationEnabled {
		t.Fatal("PUBLICATION_ENABLED=false left publication on")
	}
}

func TestLoadRejectsInvalidPublicationSettings(t *testing.T) {
	for name, values := range map[string]map[string]string{
		"enabled is not a bool": {
			"REDROID_CONTROLLER_PUBLICATION_ENABLED": "sometimes",
		},
		"timeout is not a duration": {
			"REDROID_CONTROLLER_PUBLICATION_TIMEOUT": "soon",
		},
		"timeout exceeds the step timeout": {
			"REDROID_CONTROLLER_PUBLICATION_TIMEOUT": "5m",
		},
		"poll interval is not below the timeout": {
			"REDROID_CONTROLLER_PUBLICATION_TIMEOUT":       "10s",
			"REDROID_CONTROLLER_PUBLICATION_POLL_INTERVAL": "10s",
		},
		"poll interval is zero": {
			"REDROID_CONTROLLER_PUBLICATION_POLL_INTERVAL": "0s",
		},
	} {
		t.Run(name, func(t *testing.T) {
			setMutationEnv(t)
			for key, value := range values {
				t.Setenv(key, value)
			}
			if _, err := Load(); err == nil {
				t.Fatalf("Load() accepted %v", values)
			}
		})
	}
}

// Keys a release stops reading stay in controller.env until someone removes
// them. Load never scans for unknown names, so a retired key, whatever it
// holds, must not stop the Controller from starting.
func TestLoadIgnoresRetiredKeys(t *testing.T) {
	setMutationEnv(t)
	t.Setenv("REDROID_CONTROLLER_RECLAIM_GRACE", "not-a-duration")
	t.Setenv("REDROID_CONTROLLER_PUBLICATION_REGISTRY", "not-a-registry")
	t.Setenv("REDROID_CONTROLLER_RETIRED_SETTING", "javascript:alert(1)")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if !cfg.Mutation.PublicationEnabled {
		t.Fatal("retired keys turned publication off")
	}
}

func TestLoadRejectsMutationWithoutExplicitConfirmation(t *testing.T) {
	setMutationEnv(t)
	t.Setenv("REDROID_CONTROLLER_MUTATION_CONFIRM", "")
	if _, err := Load(); err == nil {
		t.Fatal("Load() accepted mutation without confirmation")
	}
}

func TestLoadRejectsMutationAPIOnNonLoopbackAddress(t *testing.T) {
	setMutationEnv(t)
	t.Setenv("REDROID_CONTROLLER_LISTEN_ADDR", "0.0.0.0:8080")
	if _, err := Load(); err == nil {
		t.Fatal("Load() accepted non-loopback mutation API")
	}
}

// The legacy admin console was the only reason a routable mutation bind was
// ever permitted. With the console retired there is no override left, so a
// non-loopback address must fail to load however it is spelled.
func TestLoadRejectsNonLoopbackMutationAPI(t *testing.T) {
	for _, address := range []string{"0.0.0.0:8080", "192.168.10.144:8088", ":8088"} {
		t.Run(address, func(t *testing.T) {
			setMutationEnv(t)
			t.Setenv("REDROID_CONTROLLER_LISTEN_ADDR", address)
			t.Setenv("REDROID_CONTROLLER_ALLOW_REMOTE_ADMIN", "true")

			if _, err := Load(); err == nil {
				t.Fatalf("Load() accepted mutation API on %s", address)
			}
		})
	}
}

func TestLoadRejectsMutationWithoutQuotaHelperSocket(t *testing.T) {
	setMutationEnv(t)
	t.Setenv("REDROID_CONTROLLER_QUOTA_HELPER_SOCKET", "")
	if _, err := Load(); err == nil {
		t.Fatal("Load() accepted mutation without quota helper socket")
	}
}

func TestLoadRejectsShortPlatformSigningKey(t *testing.T) {
	setMutationEnv(t)
	t.Setenv("REDROID_CONTROLLER_PLATFORM_SIGNING_KEY", "too-short")
	if _, err := Load(); err == nil {
		t.Fatal("Load() accepted a short platform signing key")
	}
}

func setMutationEnv(t *testing.T) {
	t.Helper()
	values := map[string]string{
		"REDROID_CONTROLLER_OBSERVATION_ONLY":          "false",
		"REDROID_CONTROLLER_MUTATION_ENABLED":          "true",
		"REDROID_CONTROLLER_MUTATION_CONFIRM":          "I_UNDERSTAND_THIS_ENABLES_HOST_MUTATIONS",
		"REDROID_CONTROLLER_API_TOKEN":                 "0123456789abcdef0123456789abcdef",
		"REDROID_CONTROLLER_DATA_ROOT":                 "/srv/redroid/instances",
		"REDROID_CONTROLLER_QUARANTINE_ROOT":           "/srv/redroid/quarantine",
		"REDROID_CONTROLLER_QUOTA_MOUNT":               "/srv/redroid",
		"REDROID_CONTROLLER_QUOTA_HELPER_SOCKET":       "/run/redroid-controller/quota.sock",
		"REDROID_CONTROLLER_PROBE_ADB_PORT":            "5039",
		"REDROID_CONTROLLER_PROVIDER_ADB_PORT":         "5038",
		"REDROID_CONTROLLER_ADB_PORT_MIN":              "56000",
		"REDROID_CONTROLLER_ADB_PORT_MAX":              "56099",
		"REDROID_CONTROLLER_PROJECT_ID_MIN":            "20000",
		"REDROID_CONTROLLER_PROJECT_ID_MAX":            "20099",
		"REDROID_CONTROLLER_DEFAULT_TTL":               "2h",
		"REDROID_CONTROLLER_MAX_TTL":                   "24h",
		"REDROID_CONTROLLER_RECLAIM_POLICY":            "reset_then_stop",
		"REDROID_CONTROLLER_RESET_RETENTION":           "4h",
		"REDROID_CONTROLLER_DELETE_RETENTION":          "24h",
		"REDROID_CONTROLLER_WORKER_INTERVAL":           "1s",
		"REDROID_CONTROLLER_WORKER_LEASE":              "5m",
		"REDROID_CONTROLLER_STEP_TIMEOUT":              "4m",
		"REDROID_CONTROLLER_DOCKER_STOP_TIMEOUT":       "30s",
		"REDROID_CONTROLLER_CLEANUP_LEASE":             "10m",
		"REDROID_CONTROLLER_BACKOFF_BASE":              "5s",
		"REDROID_CONTROLLER_BACKOFF_MAX":               "5m",
		"REDROID_CONTROLLER_ANDROID_READY_TIMEOUT":     "3m",
		"REDROID_CONTROLLER_ANDROID_PROBE_INTERVAL":    "2s",
		"REDROID_CONTROLLER_ANDROID_READY_SUCCESSES":   "3",
		"REDROID_CONTROLLER_PUBLICATION_TIMEOUT":       "90s",
		"REDROID_CONTROLLER_PUBLICATION_POLL_INTERVAL": "3s",
		"REDROID_CONTROLLER_CAPACITY_CPU_MILLICORES":   "8000",
		"REDROID_CONTROLLER_CAPACITY_MEMORY_BYTES":     "16106127360",
		"REDROID_CONTROLLER_CAPACITY_PIDS":             "32768",
		"REDROID_CONTROLLER_CAPACITY_DISK_BYTES":       "107374182400",
		"REDROID_CONTROLLER_CAPACITY_INODES":           "10000000",
		"REDROID_CONTROLLER_RESERVE_CPU_MILLICORES":    "1000",
		"REDROID_CONTROLLER_RESERVE_MEMORY_BYTES":      "2147483648",
		"REDROID_CONTROLLER_RESERVE_PIDS":              "1024",
		"REDROID_CONTROLLER_RESERVE_DISK_BYTES":        "10737418240",
		"REDROID_CONTROLLER_RESERVE_INODES":            "1000000",
		"REDROID_PROXY_SECRET":                         "0123456789abcdef0123456789abcdef",
	}
	for name, value := range values {
		t.Setenv(name, value)
	}
}

func unsetEnv(t *testing.T, name string) {
	t.Helper()
	old, existed := os.LookupEnv(name)
	if err := os.Unsetenv(name); err != nil {
		t.Fatalf("Unsetenv(%s): %v", name, err)
	}
	t.Cleanup(func() {
		if existed {
			_ = os.Setenv(name, old)
		} else {
			_ = os.Unsetenv(name)
		}
	})
}

func TestLoadAttachIntervalDefaultsAndBounds(t *testing.T) {
	setMutationEnv(t)
	config, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if config.Mutation.AttachInterval != 15*time.Second {
		t.Fatalf("default AttachInterval = %s", config.Mutation.AttachInterval)
	}
	for value, want := range map[string]time.Duration{
		"0":   0,
		"0s":  0,
		"5s":  5 * time.Second,
		"30s": 30 * time.Second,
		"5m":  5 * time.Minute,
	} {
		t.Setenv("REDROID_CONTROLLER_ATTACH_INTERVAL", value)
		config, err := Load()
		if err != nil {
			t.Fatalf("Load(%q) error = %v", value, err)
		}
		if config.Mutation.AttachInterval != want {
			t.Fatalf("Load(%q) AttachInterval = %s", value, config.Mutation.AttachInterval)
		}
	}
	for _, value := range []string{"4s", "6m", "-15s", "fast"} {
		t.Setenv("REDROID_CONTROLLER_ATTACH_INTERVAL", value)
		if _, err := Load(); err == nil {
			t.Fatalf("Load(%q) accepted an out-of-range attach interval", value)
		}
	}
}
