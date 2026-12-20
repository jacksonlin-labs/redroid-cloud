package storage

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func realTempRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("EvalSymlinks() error = %v", err)
	}
	return root
}

func volumeSpec(root string) VolumeSpec {
	return VolumeSpec{
		InstanceID: "ins-one",
		DataPath:   filepath.Join(root, "ins-one", "data"),
		ProjectID:  20000,
	}
}

func TestVolumeManagerPrepareSeedsADBKeys(t *testing.T) {
	root := realTempRoot(t)
	keys := []byte("  QAAAAkey-one user@probe\nQAAAAkey-two user@provider  ")
	manager, err := NewVolumeManagerWithADBKeys(root, keys)
	if err != nil {
		t.Fatalf("NewVolumeManagerWithADBKeys() error = %v", err)
	}
	spec := volumeSpec(root)
	if err := manager.Prepare(spec); err != nil {
		t.Fatalf("Prepare() error = %v", err)
	}
	keysPath := filepath.Join(spec.DataPath, "misc", "adb", "adb_keys")
	body, err := os.ReadFile(keysPath)
	if err != nil {
		t.Fatalf("ReadFile(adb_keys) error = %v", err)
	}
	want := "QAAAAkey-one user@probe\nQAAAAkey-two user@provider\n"
	if string(body) != want {
		t.Fatalf("adb_keys = %q, want %q", string(body), want)
	}
	info, err := os.Stat(keysPath)
	if err != nil {
		t.Fatalf("Stat(adb_keys) error = %v", err)
	}
	if info.Mode().Perm() != 0o644 {
		t.Fatalf("adb_keys mode = %v", info.Mode())
	}
	// Idempotent: a second Prepare (e.g. rebuild) rewrites the same content.
	if err := manager.Prepare(spec); err != nil {
		t.Fatalf("second Prepare() error = %v", err)
	}
	if body, _ := os.ReadFile(keysPath); string(body) != want {
		t.Fatalf("adb_keys after re-prepare = %q", string(body))
	}
}

func TestVolumeManagerPrepareWithoutADBKeysWritesNothing(t *testing.T) {
	root := realTempRoot(t)
	manager, err := NewVolumeManager(root)
	if err != nil {
		t.Fatalf("NewVolumeManager() error = %v", err)
	}
	spec := volumeSpec(root)
	if err := manager.Prepare(spec); err != nil {
		t.Fatalf("Prepare() error = %v", err)
	}
	if _, err := os.Stat(
		filepath.Join(spec.DataPath, "misc", "adb", "adb_keys"),
	); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("adb_keys should be absent, stat err = %v", err)
	}
}

func TestVolumeManagerPrepareCreatesOwnedVolumeIdempotently(t *testing.T) {
	root := realTempRoot(t)
	manager, err := NewVolumeManager(root)
	if err != nil {
		t.Fatalf("NewVolumeManager() error = %v", err)
	}
	spec := volumeSpec(root)
	if err := manager.Prepare(spec); err != nil {
		t.Fatalf("Prepare() error = %v", err)
	}
	if err := manager.Prepare(spec); err != nil {
		t.Fatalf("second Prepare() error = %v", err)
	}
	if err := manager.Validate(spec); err != nil {
		t.Fatalf("Validate() error = %v", err)
	}
	info, err := os.Stat(spec.DataPath)
	if err != nil {
		t.Fatalf("Stat(data) error = %v", err)
	}
	if !info.IsDir() || info.Mode().Perm() != 0o750 {
		t.Fatalf("data mode = %v", info.Mode())
	}
	body, err := os.ReadFile(
		filepath.Join(filepath.Dir(spec.DataPath), ownerMarkerName),
	)
	if err != nil {
		t.Fatalf("ReadFile(marker) error = %v", err)
	}
	var marker ownerMarker
	if err := json.Unmarshal(body, &marker); err != nil {
		t.Fatalf("decode marker: %v", err)
	}
	if marker.SchemaVersion != 1 ||
		marker.InstanceID != spec.InstanceID ||
		marker.ProjectID != spec.ProjectID {
		t.Fatalf("marker = %#v", marker)
	}
}

func TestVolumeManagerRejectsUnmarkedOrMismatchedExistingDirectory(t *testing.T) {
	tests := []struct {
		name   string
		marker string
	}{
		{"missing", ""},
		{
			"foreign instance",
			`{"schemaVersion":1,"instanceId":"ins-other","projectId":20000}`,
		},
		{
			"wrong project",
			`{"schemaVersion":1,"instanceId":"ins-one","projectId":20001}`,
		},
		{
			"unknown field",
			`{"schemaVersion":1,"instanceId":"ins-one","projectId":20000,"extra":true}`,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			root := realTempRoot(t)
			spec := volumeSpec(root)
			instanceDir := filepath.Dir(spec.DataPath)
			if err := os.Mkdir(instanceDir, 0o750); err != nil {
				t.Fatalf("Mkdir(instance) error = %v", err)
			}
			if test.marker != "" {
				if err := os.WriteFile(
					filepath.Join(instanceDir, ownerMarkerName),
					[]byte(test.marker),
					0o640,
				); err != nil {
					t.Fatalf("WriteFile(marker) error = %v", err)
				}
			}
			manager, err := NewVolumeManager(root)
			if err != nil {
				t.Fatalf("NewVolumeManager() error = %v", err)
			}
			if err := manager.Prepare(spec); !errors.Is(err, ErrVolumeOwnership) {
				t.Fatalf("Prepare() error = %v", err)
			}
			if _, err := os.Stat(spec.DataPath); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("foreign data directory was created: %v", err)
			}
		})
	}
}

func TestVolumeManagerRejectsUnsafePathsAndSymlinks(t *testing.T) {
	root := realTempRoot(t)
	manager, err := NewVolumeManager(root)
	if err != nil {
		t.Fatalf("NewVolumeManager() error = %v", err)
	}
	unsafe := volumeSpec(root)
	unsafe.DataPath = filepath.Join(root, "other", "data")
	if err := manager.Prepare(unsafe); !errors.Is(err, ErrInvalidVolumeSpec) {
		t.Fatalf("unsafe path error = %v", err)
	}

	target := realTempRoot(t)
	link := filepath.Join(root, "linked-root")
	if err := os.Symlink(target, link); err != nil {
		t.Fatalf("Symlink(root) error = %v", err)
	}
	if _, err := NewVolumeManager(link); !errors.Is(err, ErrInvalidVolumeSpec) {
		t.Fatalf("symlink root error = %v", err)
	}

	spec := volumeSpec(root)
	if err := manager.Prepare(spec); err != nil {
		t.Fatalf("Prepare() error = %v", err)
	}
	if err := os.Remove(spec.DataPath); err != nil {
		t.Fatalf("Remove(data) error = %v", err)
	}
	if err := os.Symlink(target, spec.DataPath); err != nil {
		t.Fatalf("Symlink(data) error = %v", err)
	}
	if err := manager.Validate(spec); !errors.Is(err, ErrVolumeOwnership) {
		t.Fatalf("symlink data error = %v", err)
	}
}
