package storage

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func quarantineRoots(t *testing.T) (string, string) {
	t.Helper()
	mountRoot := realTempRoot(t)
	dataRoot := filepath.Join(mountRoot, "instances")
	quarantineRoot := filepath.Join(mountRoot, "quarantine")
	for _, path := range []string{dataRoot, quarantineRoot} {
		if err := os.Mkdir(path, 0o750); err != nil {
			t.Fatalf("Mkdir(%s) error = %v", path, err)
		}
	}
	return dataRoot, quarantineRoot
}

func preparedQuarantineSpec(
	t *testing.T,
	dataRoot string,
	quarantineRoot string,
) QuarantineSpec {
	t.Helper()
	volumes, err := NewVolumeManager(dataRoot)
	if err != nil {
		t.Fatalf("NewVolumeManager() error = %v", err)
	}
	volume := volumeSpec(dataRoot)
	if err := volumes.Prepare(volume); err != nil {
		t.Fatalf("Prepare() error = %v", err)
	}
	target, err := domain.QuarantinePath(
		quarantineRoot,
		volume.InstanceID,
		"op-one",
	)
	if err != nil {
		t.Fatalf("QuarantinePath() error = %v", err)
	}
	return QuarantineSpec{
		VolumeSpec:     volume,
		OperationID:    "op-one",
		QuarantinePath: target,
	}
}

func TestQuarantineManagerMovesOwnedTreeIdempotently(t *testing.T) {
	dataRoot, quarantineRoot := quarantineRoots(t)
	spec := preparedQuarantineSpec(t, dataRoot, quarantineRoot)
	manager, err := NewQuarantineManager(dataRoot, quarantineRoot)
	if err != nil {
		t.Fatalf("NewQuarantineManager() error = %v", err)
	}
	if err := manager.Move(spec); err != nil {
		t.Fatalf("Move() error = %v", err)
	}
	if err := manager.Move(spec); err != nil {
		t.Fatalf("second Move() error = %v", err)
	}
	if _, err := os.Stat(filepath.Dir(spec.DataPath)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("source still exists: %v", err)
	}
	if err := validateOwnedTree(
		spec.QuarantinePath,
		filepath.Join(spec.QuarantinePath, "data"),
		spec.InstanceID,
		spec.ProjectID,
	); err != nil {
		t.Fatalf("quarantine target validation error = %v", err)
	}
}

func TestQuarantineManagerFailsClosedForForeignTarget(t *testing.T) {
	dataRoot, quarantineRoot := quarantineRoots(t)
	spec := preparedQuarantineSpec(t, dataRoot, quarantineRoot)
	manager, err := NewQuarantineManager(dataRoot, quarantineRoot)
	if err != nil {
		t.Fatalf("NewQuarantineManager() error = %v", err)
	}
	if err := os.MkdirAll(spec.QuarantinePath, 0o750); err != nil {
		t.Fatalf("MkdirAll(target) error = %v", err)
	}
	if err := manager.Move(spec); !errors.Is(err, ErrVolumeOwnership) {
		t.Fatalf("foreign target Move() error = %v", err)
	}
	if _, err := os.Stat(filepath.Dir(spec.DataPath)); err != nil {
		t.Fatalf("source changed after conflict: %v", err)
	}
}

func TestQuarantineManagerCleanupHandlesCrashTombstone(t *testing.T) {
	dataRoot, quarantineRoot := quarantineRoots(t)
	spec := preparedQuarantineSpec(t, dataRoot, quarantineRoot)
	manager, err := NewQuarantineManager(dataRoot, quarantineRoot)
	if err != nil {
		t.Fatalf("NewQuarantineManager() error = %v", err)
	}
	if err := manager.Move(spec); err != nil {
		t.Fatalf("Move() error = %v", err)
	}
	tombstone := spec.QuarantinePath + ".deleting"
	if err := os.Rename(spec.QuarantinePath, tombstone); err != nil {
		t.Fatalf("simulate cleanup crash: %v", err)
	}
	if err := manager.Cleanup(spec); err != nil {
		t.Fatalf("Cleanup() error = %v", err)
	}
	if err := manager.Cleanup(spec); err != nil {
		t.Fatalf("second Cleanup() error = %v", err)
	}
	if _, err := os.Stat(tombstone); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("tombstone still exists: %v", err)
	}
}

func TestQuarantineManagerCleanupPreservesReplacementGeneration(t *testing.T) {
	dataRoot, quarantineRoot := quarantineRoots(t)
	spec := preparedQuarantineSpec(t, dataRoot, quarantineRoot)
	manager, err := NewQuarantineManager(dataRoot, quarantineRoot)
	if err != nil {
		t.Fatalf("NewQuarantineManager() error = %v", err)
	}
	if err := manager.Move(spec); err != nil {
		t.Fatalf("Move() error = %v", err)
	}
	replacement := spec.VolumeSpec
	replacement.ProjectID = spec.ProjectID + 1
	volumes, err := NewVolumeManager(dataRoot)
	if err != nil {
		t.Fatalf("NewVolumeManager() error = %v", err)
	}
	if err := volumes.Prepare(replacement); err != nil {
		t.Fatalf("Prepare(replacement) error = %v", err)
	}
	if err := manager.Cleanup(spec); err != nil {
		t.Fatalf("Cleanup() error = %v", err)
	}
	if err := volumes.Validate(replacement); err != nil {
		t.Fatalf("replacement changed during cleanup: %v", err)
	}
	if _, err := os.Stat(spec.QuarantinePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("quarantine target still exists: %v", err)
	}
}

func TestQuarantineManagerCleanupResumesWithExternalOwnershipSidecar(t *testing.T) {
	dataRoot, quarantineRoot := quarantineRoots(t)
	spec := preparedQuarantineSpec(t, dataRoot, quarantineRoot)
	manager, err := NewQuarantineManager(dataRoot, quarantineRoot)
	if err != nil {
		t.Fatalf("NewQuarantineManager() error = %v", err)
	}
	if err := manager.Move(spec); err != nil {
		t.Fatalf("Move() error = %v", err)
	}
	tombstone := spec.QuarantinePath + ".deleting"
	if err := os.Rename(spec.QuarantinePath, tombstone); err != nil {
		t.Fatalf("Rename(tombstone) error = %v", err)
	}
	marker, err := json.Marshal(ownerMarker{
		SchemaVersion: 1,
		InstanceID:    spec.InstanceID,
		ProjectID:     spec.ProjectID,
	})
	if err != nil {
		t.Fatalf("Marshal(marker) error = %v", err)
	}
	sidecar := tombstone + ".owner.json"
	if err := os.WriteFile(sidecar, marker, 0o640); err != nil {
		t.Fatalf("WriteFile(sidecar) error = %v", err)
	}
	if err := os.Remove(filepath.Join(tombstone, ownerMarkerName)); err != nil {
		t.Fatalf("Remove(internal marker) error = %v", err)
	}
	if err := manager.Cleanup(spec); err != nil {
		t.Fatalf("Cleanup() error = %v", err)
	}
	for _, path := range []string{tombstone, sidecar} {
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s still exists: %v", path, err)
		}
	}
}

func TestQuarantineManagerCleanupRejectsForeignTombstone(t *testing.T) {
	dataRoot, quarantineRoot := quarantineRoots(t)
	spec := preparedQuarantineSpec(t, dataRoot, quarantineRoot)
	manager, err := NewQuarantineManager(dataRoot, quarantineRoot)
	if err != nil {
		t.Fatalf("NewQuarantineManager() error = %v", err)
	}
	parent := filepath.Dir(spec.QuarantinePath)
	if err := os.Mkdir(parent, 0o750); err != nil {
		t.Fatalf("Mkdir(parent) error = %v", err)
	}
	if err := os.Mkdir(spec.QuarantinePath+".deleting", 0o750); err != nil {
		t.Fatalf("Mkdir(tombstone) error = %v", err)
	}
	if err := os.RemoveAll(filepath.Dir(spec.DataPath)); err != nil {
		t.Fatalf("RemoveAll(source) error = %v", err)
	}
	if err := manager.Cleanup(spec); !errors.Is(err, ErrVolumeOwnership) {
		t.Fatalf("foreign tombstone Cleanup() error = %v", err)
	}
}

func TestNewQuarantineManagerRejectsNestedRoots(t *testing.T) {
	root := realTempRoot(t)
	nested := filepath.Join(root, "nested")
	if err := os.Mkdir(nested, 0o750); err != nil {
		t.Fatalf("Mkdir(nested) error = %v", err)
	}
	if _, err := NewQuarantineManager(root, nested); !errors.Is(
		err,
		ErrInvalidQuarantineSpec,
	) {
		t.Fatalf("nested roots error = %v", err)
	}
}
