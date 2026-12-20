package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadHelperConfigAcceptsFixedPolicy(t *testing.T) {
	setHelperEnv(t)
	cfg, err := loadHelperConfig()
	if err != nil {
		t.Fatalf("loadHelperConfig() error = %v", err)
	}
	if cfg.SocketPath != "/run/redroid-controller/quota.sock" ||
		cfg.SocketGroup != "redroid-controller" ||
		cfg.QuarantineRoot != "/srv/redroid-pilot/quarantine" ||
		cfg.ProjectIDMin != 20000 ||
		cfg.ProjectIDMax != 20009 {
		t.Fatalf("config = %#v", cfg)
	}
}

func TestLoadHelperConfigRequiresExplicitConfirmation(t *testing.T) {
	setHelperEnv(t)
	t.Setenv("REDROID_QUOTA_HELPER_CONFIRM", "")
	if _, err := loadHelperConfig(); err == nil {
		t.Fatal("loadHelperConfig() accepted missing confirmation")
	}
}

func TestListenUnixRefusesNonSocketTarget(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("EvalSymlinks() error = %v", err)
	}
	path := filepath.Join(root, "quota.sock")
	if err := os.WriteFile(path, []byte("owned"), 0o600); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}
	if _, err := listenUnix(path, "redroid-controller"); err == nil {
		t.Fatal("listenUnix() replaced a non-socket target")
	}
	body, err := os.ReadFile(path)
	if err != nil || string(body) != "owned" {
		t.Fatalf("target changed: body=%q error=%v", body, err)
	}
}

func setHelperEnv(t *testing.T) {
	t.Helper()
	for name, value := range map[string]string{
		"REDROID_QUOTA_HELPER_CONFIRM":         "I_UNDERSTAND_THIS_SERVICE_MODIFIES_XFS_QUOTAS",
		"REDROID_QUOTA_HELPER_SOCKET":          "/run/redroid-controller/quota.sock",
		"REDROID_QUOTA_HELPER_SOCKET_GROUP":    "redroid-controller",
		"REDROID_QUOTA_HELPER_DATA_ROOT":       "/srv/redroid-pilot/instances",
		"REDROID_QUOTA_HELPER_QUARANTINE_ROOT": "/srv/redroid-pilot/quarantine",
		"REDROID_QUOTA_HELPER_MOUNT":           "/srv/redroid-pilot",
		"REDROID_QUOTA_HELPER_PROJECT_ID_MIN":  "20000",
		"REDROID_QUOTA_HELPER_PROJECT_ID_MAX":  "20009",
	} {
		t.Setenv(name, value)
	}
}
