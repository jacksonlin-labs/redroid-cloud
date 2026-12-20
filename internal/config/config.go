package config

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/imagebuild"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/proxycheck"
)

const (
	defaultListenAddress     = "127.0.0.1:8080"
	defaultDatabasePath      = "/var/lib/redroid-controller/controller.db"
	defaultDockerSocket      = "/var/run/docker.sock"
	defaultDockerAPIVersion  = "1.53"
	defaultShutdownTimeout   = 15 * time.Second
	defaultReconcileInterval = 30 * time.Second
	defaultHistoryRetention  = 1000

	defaultPublicationTimeout      = time.Minute
	defaultPublicationPollInterval = 2 * time.Second
)

type Config struct {
	ListenAddress     string
	DatabasePath      string
	DockerSocket      string
	DockerAPIVersion  string
	ShutdownTimeout   time.Duration
	ReconcileInterval time.Duration
	HistoryRetention  int
	ObservationOnly   bool
	Mutation          MutationConfig
}

type MutationConfig struct {
	Enabled             bool
	APIToken            string
	PlatformSigningKey  string
	DataRoot            string
	InstanceADBKeysFile string
	QuarantineRoot      string
	QuotaMount          string
	QuotaHelperSocket   string
	GPURenderNode       string
	ADBExecutable       string
	ProbeADBHost        string
	ProbeADBPort        int
	ProviderADBHost     string
	ProviderADBPort     int
	// PublicationEnabled connects running instances to the provider adb
	// server (5038), the only device data plane (ADR-021).
	PublicationEnabled    bool
	ADBPortMin            int
	ADBPortMax            int
	ProjectIDMin          int
	ProjectIDMax          int
	Capacity              domain.CapacityPolicy
	InstanceNetwork       domain.InstanceNetworkPolicy
	ProxyRouter           ProxyRouterConfig
	ImageBuild            imagebuild.Config
	DefaultTTL            time.Duration
	MaxTTL                time.Duration
	ReclaimPolicy         domain.ReclaimPolicy
	ResetRetention        time.Duration
	DeleteRetention       time.Duration
	WorkerInterval        time.Duration
	WorkerLease           time.Duration
	StepTimeout           time.Duration
	DockerStopTimeout     time.Duration
	CleanupLease          time.Duration
	BackoffBase           time.Duration
	BackoffMax            time.Duration
	AndroidReadyTimeout   time.Duration
	AndroidProbeInterval  time.Duration
	AndroidReadySuccesses int
	// PublicationTimeout bounds how long a publish or unpublish waits for the
	// provider adb server to report the device ready or gone;
	// PublicationPollInterval is how often it asks.
	PublicationTimeout      time.Duration
	PublicationPollInterval time.Duration
	// AttachInterval is how often published instances missing from the
	// provider adb server are reconnected; 0 turns the reconciler off.
	AttachInterval time.Duration
}

func Load() (Config, error) {
	observationOnly, err := boolEnv("REDROID_CONTROLLER_OBSERVATION_ONLY", true)
	if err != nil {
		return Config{}, err
	}
	reconcileInterval, err := durationEnv(
		"REDROID_CONTROLLER_RECONCILE_INTERVAL",
		defaultReconcileInterval,
	)
	if err != nil {
		return Config{}, err
	}
	historyRetention, err := intEnv(
		"REDROID_CONTROLLER_HISTORY_RETENTION",
		defaultHistoryRetention,
	)
	if err != nil {
		return Config{}, err
	}
	mutationEnabled, err := boolEnv("REDROID_CONTROLLER_MUTATION_ENABLED", false)
	if err != nil {
		return Config{}, err
	}
	if mutationEnabled == observationOnly {
		return Config{}, errors.New(
			"exactly one of observation-only or mutation mode must be selected",
		)
	}

	shutdownTimeout, err := durationEnv(
		"REDROID_CONTROLLER_SHUTDOWN_TIMEOUT",
		defaultShutdownTimeout,
	)
	if err != nil {
		return Config{}, err
	}

	cfg := Config{
		ListenAddress:     stringEnv("REDROID_CONTROLLER_LISTEN_ADDR", defaultListenAddress),
		DatabasePath:      stringEnv("REDROID_CONTROLLER_DATABASE_PATH", defaultDatabasePath),
		DockerSocket:      stringEnv("REDROID_CONTROLLER_DOCKER_SOCKET", defaultDockerSocket),
		DockerAPIVersion:  stringEnv("REDROID_CONTROLLER_DOCKER_API_VERSION", defaultDockerAPIVersion),
		ShutdownTimeout:   shutdownTimeout,
		ReconcileInterval: reconcileInterval,
		HistoryRetention:  historyRetention,
		ObservationOnly:   observationOnly,
	}
	if mutationEnabled {
		cfg.Mutation, err = loadMutationConfig()
		if err != nil {
			return Config{}, err
		}
		cfg.Mutation.Enabled = true
		// The only client is the platform on this host. The legacy admin
		// console was the sole reason a routable bind was ever allowed, and it
		// is gone, so there is no longer an override for this.
		host, _, splitErr := net.SplitHostPort(cfg.ListenAddress)
		ip := net.ParseIP(host)
		if splitErr != nil || ip == nil || !ip.IsLoopback() {
			return Config{}, errors.New(
				"mutation API listen address must use an explicit loopback IP",
			)
		}
	}

	if strings.TrimSpace(cfg.ListenAddress) == "" {
		return Config{}, errors.New("listen address must not be empty")
	}
	if strings.TrimSpace(cfg.DatabasePath) == "" {
		return Config{}, errors.New("database path must not be empty")
	}
	if strings.TrimSpace(cfg.DockerSocket) == "" {
		return Config{}, errors.New("docker socket must not be empty")
	}
	if !strings.HasPrefix(cfg.DockerAPIVersion, "1.") {
		return Config{}, fmt.Errorf(
			"docker API version %q must have the form 1.x",
			cfg.DockerAPIVersion,
		)
	}
	if cfg.HistoryRetention < 1 {
		return Config{}, errors.New("history retention must be positive")
	}

	return cfg, nil
}

// ProxyRouterConfig points the Controller at the host proxy router that
// enforces per-instance egress. Every value here must agree with
// /etc/redroid-proxy/redroid-proxy.env; a mismatch steers instance traffic at a
// port nothing is listening on.
type ProxyRouterConfig struct {
	ConfigPath         string
	ExternalController string
	Secret             string
	RedirPort          int
	DNSPort            int
	FakeIPRange        string
	Nameservers        []string
	ReloadTimeout      time.Duration
	// CheckTarget and CheckTimeout govern the connectivity probe the console
	// runs against a network profile. The target is a host:port the probe opens
	// a TLS session to; it is settable because a deployment without reach to the
	// default one would otherwise report every profile as broken.
	CheckTarget  string
	CheckTimeout time.Duration
}

func loadMutationConfig() (MutationConfig, error) {
	if stringEnv("REDROID_CONTROLLER_MUTATION_CONFIRM", "") !=
		"I_UNDERSTAND_THIS_ENABLES_HOST_MUTATIONS" {
		return MutationConfig{}, errors.New("mutation confirmation is required")
	}
	config := MutationConfig{
		APIToken:           stringEnv("REDROID_CONTROLLER_API_TOKEN", ""),
		PlatformSigningKey: stringEnv("REDROID_CONTROLLER_PLATFORM_SIGNING_KEY", ""),
		DataRoot:           stringEnv("REDROID_CONTROLLER_DATA_ROOT", ""),
		InstanceADBKeysFile: stringEnv(
			"REDROID_CONTROLLER_INSTANCE_ADB_KEYS_FILE",
			"",
		),
		QuarantineRoot: stringEnv("REDROID_CONTROLLER_QUARANTINE_ROOT", ""),
		QuotaMount:     stringEnv("REDROID_CONTROLLER_QUOTA_MOUNT", ""),
		QuotaHelperSocket: stringEnv(
			"REDROID_CONTROLLER_QUOTA_HELPER_SOCKET",
			"",
		),
		GPURenderNode:   stringEnv("REDROID_CONTROLLER_GPU_RENDER_NODE", ""),
		ADBExecutable:   stringEnv("REDROID_CONTROLLER_ADB_EXECUTABLE", "/usr/bin/adb"),
		ProbeADBHost:    stringEnv("REDROID_CONTROLLER_PROBE_ADB_HOST", "127.0.0.1"),
		ProviderADBHost: stringEnv("REDROID_CONTROLLER_PROVIDER_ADB_HOST", "127.0.0.1"),
	}
	var err error
	for name, target := range map[string]*int{
		"REDROID_CONTROLLER_PROBE_ADB_PORT":    &config.ProbeADBPort,
		"REDROID_CONTROLLER_PROVIDER_ADB_PORT": &config.ProviderADBPort,
		"REDROID_CONTROLLER_ADB_PORT_MIN":      &config.ADBPortMin,
		"REDROID_CONTROLLER_ADB_PORT_MAX":      &config.ADBPortMax,
		"REDROID_CONTROLLER_PROJECT_ID_MIN":    &config.ProjectIDMin,
		"REDROID_CONTROLLER_PROJECT_ID_MAX":    &config.ProjectIDMax,
	} {
		*target, err = requiredIntEnv(name)
		if err != nil {
			return MutationConfig{}, err
		}
	}
	config.InstanceNetwork = domain.InstanceNetworkPolicy{
		Name: stringEnv("REDROID_CONTROLLER_INSTANCE_NETWORK", "redroid-net"),
		Subnet: stringEnv(
			"REDROID_CONTROLLER_INSTANCE_SUBNET",
			"172.20.0.0/16",
		),
		Gateway: stringEnv(
			"REDROID_CONTROLLER_INSTANCE_GATEWAY",
			"172.20.0.1",
		),
	}
	config.InstanceNetwork.HostMin, err = intEnv(
		"REDROID_CONTROLLER_INSTANCE_HOST_MIN",
		2,
	)
	if err != nil {
		return MutationConfig{}, err
	}
	config.InstanceNetwork.HostMax, err = intEnv(
		"REDROID_CONTROLLER_INSTANCE_HOST_MAX",
		254,
	)
	if err != nil {
		return MutationConfig{}, err
	}
	if err := config.InstanceNetwork.Validate(); err != nil {
		return MutationConfig{}, err
	}
	config.ProxyRouter, err = loadProxyRouterConfig()
	if err != nil {
		return MutationConfig{}, err
	}
	config.ImageBuild, err = loadImageBuildConfig()
	if err != nil {
		return MutationConfig{}, err
	}
	// Publication is on unless switched off: every device operation goes
	// through the provider adb server (ADR-021), so an instance that is not
	// published there cannot be used at all.
	config.PublicationEnabled, err = boolEnv(
		"REDROID_CONTROLLER_PUBLICATION_ENABLED",
		true,
	)
	if err != nil {
		return MutationConfig{}, err
	}
	config.PublicationTimeout, err = durationEnv(
		"REDROID_CONTROLLER_PUBLICATION_TIMEOUT",
		defaultPublicationTimeout,
	)
	if err != nil {
		return MutationConfig{}, err
	}
	config.PublicationPollInterval, err = durationEnv(
		"REDROID_CONTROLLER_PUBLICATION_POLL_INTERVAL",
		defaultPublicationPollInterval,
	)
	if err != nil {
		return MutationConfig{}, err
	}
	for name, target := range map[string]*time.Duration{
		"REDROID_CONTROLLER_DEFAULT_TTL":            &config.DefaultTTL,
		"REDROID_CONTROLLER_MAX_TTL":                &config.MaxTTL,
		"REDROID_CONTROLLER_RESET_RETENTION":        &config.ResetRetention,
		"REDROID_CONTROLLER_DELETE_RETENTION":       &config.DeleteRetention,
		"REDROID_CONTROLLER_WORKER_INTERVAL":        &config.WorkerInterval,
		"REDROID_CONTROLLER_WORKER_LEASE":           &config.WorkerLease,
		"REDROID_CONTROLLER_STEP_TIMEOUT":           &config.StepTimeout,
		"REDROID_CONTROLLER_DOCKER_STOP_TIMEOUT":    &config.DockerStopTimeout,
		"REDROID_CONTROLLER_CLEANUP_LEASE":          &config.CleanupLease,
		"REDROID_CONTROLLER_BACKOFF_BASE":           &config.BackoffBase,
		"REDROID_CONTROLLER_BACKOFF_MAX":            &config.BackoffMax,
		"REDROID_CONTROLLER_ANDROID_READY_TIMEOUT":  &config.AndroidReadyTimeout,
		"REDROID_CONTROLLER_ANDROID_PROBE_INTERVAL": &config.AndroidProbeInterval,
	} {
		*target, err = requiredDurationEnv(name)
		if err != nil {
			return MutationConfig{}, err
		}
	}
	config.AttachInterval, err = attachIntervalEnv()
	if err != nil {
		return MutationConfig{}, err
	}
	config.AndroidReadySuccesses, err = requiredIntEnv(
		"REDROID_CONTROLLER_ANDROID_READY_SUCCESSES",
	)
	if err != nil {
		return MutationConfig{}, err
	}
	config.ReclaimPolicy = domain.ReclaimPolicy(
		stringEnv("REDROID_CONTROLLER_RECLAIM_POLICY", ""),
	)
	config.Capacity = domain.CapacityPolicy{Enabled: true}
	for name, target := range map[string]*int64{
		"REDROID_CONTROLLER_CAPACITY_CPU_MILLICORES": &config.Capacity.CPUMillicores,
		"REDROID_CONTROLLER_CAPACITY_MEMORY_BYTES":   &config.Capacity.MemoryBytes,
		"REDROID_CONTROLLER_CAPACITY_PIDS":           &config.Capacity.Pids,
		"REDROID_CONTROLLER_CAPACITY_DISK_BYTES":     &config.Capacity.DiskBytes,
		"REDROID_CONTROLLER_CAPACITY_INODES":         &config.Capacity.Inodes,
		"REDROID_CONTROLLER_RESERVE_CPU_MILLICORES":  &config.Capacity.ReserveCPUMillicores,
		"REDROID_CONTROLLER_RESERVE_MEMORY_BYTES":    &config.Capacity.ReserveMemoryBytes,
		"REDROID_CONTROLLER_RESERVE_PIDS":            &config.Capacity.ReservePids,
		"REDROID_CONTROLLER_RESERVE_DISK_BYTES":      &config.Capacity.ReserveDiskBytes,
		"REDROID_CONTROLLER_RESERVE_INODES":          &config.Capacity.ReserveInodes,
	} {
		*target, err = requiredInt64Env(name)
		if err != nil {
			return MutationConfig{}, err
		}
	}
	if len(config.APIToken) < 32 ||
		config.DataRoot == "" ||
		config.QuarantineRoot == "" ||
		config.QuotaMount == "" ||
		!validSocketPath(config.QuotaHelperSocket) ||
		!validGPURenderNode(config.GPURenderNode) ||
		config.ProbeADBPort == config.ProviderADBPort ||
		config.ProbeADBPort > 65535 ||
		config.ProviderADBPort > 65535 ||
		config.ADBPortMin < 1024 ||
		config.ADBPortMax > 65535 ||
		config.ADBPortMin > config.ADBPortMax ||
		config.ProjectIDMin > config.ProjectIDMax ||
		config.WorkerLease <= config.StepTimeout ||
		config.DockerStopTimeout >= config.StepTimeout ||
		config.AndroidReadyTimeout > config.StepTimeout ||
		config.PublicationTimeout > config.StepTimeout ||
		config.DefaultTTL > config.MaxTTL ||
		config.BackoffMax < config.BackoffBase ||
		config.AndroidProbeInterval >= config.AndroidReadyTimeout ||
		config.PublicationPollInterval >= config.PublicationTimeout ||
		config.AndroidReadySuccesses < 1 ||
		!config.ReclaimPolicy.Valid() {
		return MutationConfig{}, errors.New("mutation runtime policy is invalid")
	}
	if config.PlatformSigningKey != "" && len(config.PlatformSigningKey) < 32 {
		return MutationConfig{}, errors.New("platform signing key must contain at least 32 characters")
	}
	if err := config.Capacity.Validate(); err != nil {
		return MutationConfig{}, err
	}
	return config, nil
}

// An empty value keeps host GPU mode disabled. Anything else must name a
// render node, so a boot profile can never map a display or a foreign device.
func validGPURenderNode(value string) bool {
	if value == "" {
		return true
	}
	clean := filepath.Clean(value)
	return filepath.IsAbs(clean) &&
		filepath.Dir(clean) == "/dev/dri" &&
		strings.HasPrefix(filepath.Base(clean), "renderD")
}

func validSocketPath(value string) bool {
	clean := filepath.Clean(value)
	return filepath.IsAbs(clean) && clean != string(filepath.Separator)
}

func stringEnv(name, fallback string) string {
	if value, ok := os.LookupEnv(name); ok {
		return value
	}
	return fallback
}

func boolEnv(name string, fallback bool) (bool, error) {
	value, ok := os.LookupEnv(name)
	if !ok {
		return fallback, nil
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return false, fmt.Errorf("%s: %w", name, err)
	}
	return parsed, nil
}

const (
	defaultAttachInterval = 15 * time.Second
	minAttachInterval     = 5 * time.Second
	maxAttachInterval     = 5 * time.Minute
)

// attachIntervalEnv reads REDROID_CONTROLLER_ATTACH_INTERVAL: a Go duration
// between 5s and 5m, or 0 to disable the attach reconciler.
func attachIntervalEnv() (time.Duration, error) {
	const name = "REDROID_CONTROLLER_ATTACH_INTERVAL"
	value, ok := os.LookupEnv(name)
	if !ok {
		return defaultAttachInterval, nil
	}
	if value == "0" {
		return 0, nil
	}
	parsed, err := time.ParseDuration(value)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", name, err)
	}
	if parsed == 0 {
		return 0, nil
	}
	if parsed < minAttachInterval || parsed > maxAttachInterval {
		return 0, fmt.Errorf("%s must be 0 or between 5s and 5m", name)
	}
	return parsed, nil
}

func durationEnv(name string, fallback time.Duration) (time.Duration, error) {
	value, ok := os.LookupEnv(name)
	if !ok {
		return fallback, nil
	}
	parsed, err := time.ParseDuration(value)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", name, err)
	}
	if parsed <= 0 {
		return 0, fmt.Errorf("%s must be positive", name)
	}
	return parsed, nil
}

func intEnv(name string, fallback int) (int, error) {
	value, ok := os.LookupEnv(name)
	if !ok {
		return fallback, nil
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", name, err)
	}
	return parsed, nil
}

func requiredIntEnv(name string) (int, error) {
	value, ok := os.LookupEnv(name)
	if !ok || value == "" {
		return 0, fmt.Errorf("%s is required", name)
	}
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("%s must be a positive integer", name)
	}
	return parsed, nil
}

func requiredInt64Env(name string) (int64, error) {
	value, ok := os.LookupEnv(name)
	if !ok || value == "" {
		return 0, fmt.Errorf("%s is required", name)
	}
	parsed, err := strconv.ParseInt(value, 10, 64)
	if err != nil || parsed < 0 {
		return 0, fmt.Errorf("%s must be a non-negative integer", name)
	}
	return parsed, nil
}

func requiredDurationEnv(name string) (time.Duration, error) {
	value, ok := os.LookupEnv(name)
	if !ok || value == "" {
		return 0, fmt.Errorf("%s is required", name)
	}
	parsed, err := time.ParseDuration(value)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("%s must be a positive duration", name)
	}
	return parsed, nil
}

// loadImageBuildConfig pins the two payloads the identity and GMS images are
// built from. The defaults match third_party/redroid/build.sh; a URL and its
// checksum always move together, so a half-configured pair is refused rather
// than silently falling back to the default for the other half.
func loadImageBuildConfig() (imagebuild.Config, error) {
	config := imagebuild.DefaultConfig()
	magiskURL := stringEnv("REDROID_CONTROLLER_MAGISK_URL", "")
	magiskSum := stringEnv("REDROID_CONTROLLER_MAGISK_SHA256", "")
	if (magiskURL == "") != (magiskSum == "") {
		return imagebuild.Config{}, errors.New(
			"REDROID_CONTROLLER_MAGISK_URL and _SHA256 must be set together",
		)
	}
	if magiskURL != "" {
		config.Magisk = imagebuild.Asset{URL: magiskURL, SHA256: magiskSum}
	}
	gappsURL := stringEnv("REDROID_CONTROLLER_GAPPS_URL", "")
	gappsSum := stringEnv("REDROID_CONTROLLER_GAPPS_SHA256", "")
	if (gappsURL == "") != (gappsSum == "") {
		return imagebuild.Config{}, errors.New(
			"REDROID_CONTROLLER_GAPPS_URL and _SHA256 must be set together",
		)
	}
	if gappsURL != "" {
		config.GApps = imagebuild.Asset{URL: gappsURL, SHA256: gappsSum}
	}
	timeout, err := durationEnv(
		"REDROID_CONTROLLER_IMAGE_BUILD_DOWNLOAD_TIMEOUT",
		config.DownloadTimeout,
	)
	if err != nil {
		return imagebuild.Config{}, err
	}
	config.DownloadTimeout = timeout
	return config, nil
}

func loadProxyRouterConfig() (ProxyRouterConfig, error) {
	config := ProxyRouterConfig{
		ConfigPath: stringEnv(
			"REDROID_PROXY_CONFIG_PATH",
			"/etc/redroid-proxy/config.yaml",
		),
		ExternalController: stringEnv(
			"REDROID_PROXY_EXTERNAL_CONTROLLER",
			"127.0.0.1:9900",
		),
		Secret: stringEnv("REDROID_PROXY_SECRET", ""),
		FakeIPRange: stringEnv(
			"REDROID_PROXY_FAKE_IP_RANGE",
			"198.18.0.0/16",
		),
		CheckTarget: stringEnv(
			"REDROID_PROXY_CHECK_TARGET",
			proxycheck.DefaultTarget,
		),
	}
	var err error
	config.RedirPort, err = intEnv("REDROID_PROXY_REDIR_PORT", 7892)
	if err != nil {
		return ProxyRouterConfig{}, err
	}
	config.DNSPort, err = intEnv("REDROID_PROXY_DNS_PORT", 1053)
	if err != nil {
		return ProxyRouterConfig{}, err
	}
	config.ReloadTimeout, err = durationEnv(
		"REDROID_PROXY_RELOAD_TIMEOUT",
		10*time.Second,
	)
	if err != nil {
		return ProxyRouterConfig{}, err
	}
	config.CheckTimeout, err = durationEnv(
		"REDROID_PROXY_CHECK_TIMEOUT",
		proxycheck.DefaultTimeout,
	)
	if err != nil {
		return ProxyRouterConfig{}, err
	}
	for _, nameserver := range strings.Split(
		stringEnv("REDROID_PROXY_NAMESERVERS", "223.5.5.5,119.29.29.29"),
		",",
	) {
		nameserver = strings.TrimSpace(nameserver)
		if nameserver != "" {
			config.Nameservers = append(config.Nameservers, nameserver)
		}
	}
	if config.Secret == "" {
		return ProxyRouterConfig{}, errors.New(
			"REDROID_PROXY_SECRET is required: without it the Controller " +
				"cannot reload the router and instance egress would go stale",
		)
	}
	if !filepath.IsAbs(config.ConfigPath) {
		return ProxyRouterConfig{}, errors.New(
			"proxy router config path must be absolute",
		)
	}
	return config, nil
}
