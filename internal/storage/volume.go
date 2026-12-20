package storage

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

const ownerMarkerName = ".redroid-controller-owner.json"

type ownerMarker struct {
	SchemaVersion int    `json:"schemaVersion"`
	InstanceID    string `json:"instanceId"`
	ProjectID     int    `json:"projectId"`
}

type VolumeManager struct {
	dataRoot string
	adbKeys  []byte
}

func NewVolumeManager(dataRoot string) (*VolumeManager, error) {
	return NewVolumeManagerWithADBKeys(dataRoot, nil)
}

// NewVolumeManagerWithADBKeys builds a VolumeManager that also seeds authorised
// ADB public keys into every prepared instance. User/release-keys images (e.g.
// the GMS builds) run adbd in auth-required mode regardless of ro.adb.secure, so
// without a pre-authorised key the controller's readiness probe and the provider adb
// server can never connect and create wedges at wait_android_ready. Passing the
// controller's own probe key and the provider adb server key here authorises them at
// first boot. Empty keys keep the legacy behaviour (nothing is written), which
// is correct for debuggable images that do not require auth.
func NewVolumeManagerWithADBKeys(
	dataRoot string,
	authorizedADBKeys []byte,
) (*VolumeManager, error) {
	cleanRoot := filepath.Clean(dataRoot)
	if !filepath.IsAbs(cleanRoot) || cleanRoot == string(filepath.Separator) {
		return nil, fmt.Errorf("%w: data root is unsafe", ErrInvalidVolumeSpec)
	}
	info, err := os.Lstat(cleanRoot)
	if err != nil {
		return nil, fmt.Errorf("%w: inspect data root: %v", ErrVolumeIO, err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: data root is not a real directory", ErrInvalidVolumeSpec)
	}
	resolved, err := filepath.EvalSymlinks(cleanRoot)
	if err != nil || resolved != cleanRoot {
		return nil, fmt.Errorf(
			"%w: data root contains a symbolic link",
			ErrInvalidVolumeSpec,
		)
	}
	return &VolumeManager{
		dataRoot: cleanRoot,
		adbKeys:  normalizeADBKeys(authorizedADBKeys),
	}, nil
}

func (m *VolumeManager) Prepare(spec VolumeSpec) error {
	if err := spec.validate(m.dataRoot); err != nil {
		return err
	}
	instanceDir := filepath.Dir(spec.DataPath)
	created, err := mkdirInstance(instanceDir)
	if err != nil {
		return err
	}
	expectedMarker := ownerMarker{
		SchemaVersion: 1,
		InstanceID:    spec.InstanceID,
		ProjectID:     spec.ProjectID,
	}
	if created {
		if err := writeOwnerMarker(instanceDir, expectedMarker); err != nil {
			return err
		}
	} else if err := validateOwnerMarker(instanceDir, expectedMarker); err != nil {
		return err
	}
	if err := ensureDataDirectory(spec.DataPath); err != nil {
		return err
	}
	return m.seedADBKeys(spec.DataPath)
}

// AuthorizedADBKeys is the normalised key blob seeded into every instance, for
// the post-start refresh inside the container (see DockerStepExecutor).
func (m *VolumeManager) AuthorizedADBKeys() []byte {
	return append([]byte(nil), m.adbKeys...)
}

// seedADBKeys writes the authorised ADB public keys to
// <dataPath>/misc/adb/adb_keys so adbd trusts the controller's probe and the
// provider adb server on first boot. It is idempotent (rewritten every Prepare, so rebuild
// and reset re-seed) and a no-op when no keys are configured. adbd reads this
// file as root at startup; SELinux is disabled in these containers, so the
// on-host owner does not affect readability.
func (m *VolumeManager) seedADBKeys(dataPath string) error {
	if len(m.adbKeys) == 0 {
		return nil
	}
	adbDir := filepath.Join(dataPath, "misc", "adb")
	if err := os.MkdirAll(adbDir, 0o750); err != nil {
		return fmt.Errorf("%w: create adb key directory: %v", ErrVolumeIO, err)
	}
	keysPath := filepath.Join(adbDir, "adb_keys")
	if err := os.WriteFile(keysPath, m.adbKeys, 0o644); err != nil {
		return fmt.Errorf("%w: write adb keys: %v", ErrVolumeIO, err)
	}
	// Force 0644 with an explicit chmod: adbd runs as the shell user, not the
	// controller uid that writes this file, so it must be world-readable or
	// every probe comes back unauthorized. os.WriteFile's mode is masked by the
	// process umask (0027 for the service, which drops the world-read bit to
	// 0640), and it does not touch an already-existing file's mode on re-seed;
	// chmod ignores umask and fixes both. The contents are public keys.
	if err := os.Chmod(keysPath, 0o644); err != nil {
		return fmt.Errorf("%w: chmod adb keys: %v", ErrVolumeIO, err)
	}
	return nil
}

// normalizeADBKeys trims stray whitespace and guarantees the key blob ends with
// a single trailing newline, since adbd parses adb_keys one key per line.
func normalizeADBKeys(keys []byte) []byte {
	trimmed := bytes.TrimSpace(keys)
	if len(trimmed) == 0 {
		return nil
	}
	return append(trimmed, '\n')
}

func (m *VolumeManager) Validate(spec VolumeSpec) error {
	if err := spec.validate(m.dataRoot); err != nil {
		return err
	}
	instanceDir := filepath.Dir(spec.DataPath)
	info, err := os.Lstat(instanceDir)
	if err != nil {
		return fmt.Errorf("%w: inspect instance directory: %v", ErrVolumeIO, err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf(
			"%w: instance path is not a real directory",
			ErrVolumeOwnership,
		)
	}
	expected := ownerMarker{
		SchemaVersion: 1,
		InstanceID:    spec.InstanceID,
		ProjectID:     spec.ProjectID,
	}
	if err := validateOwnerMarker(instanceDir, expected); err != nil {
		return err
	}
	return validateDataDirectory(spec.DataPath)
}

func mkdirInstance(path string) (bool, error) {
	err := os.Mkdir(path, 0o750)
	if err == nil {
		return true, nil
	}
	if !errors.Is(err, os.ErrExist) {
		return false, fmt.Errorf("%w: create instance directory: %v", ErrVolumeIO, err)
	}
	info, statErr := os.Lstat(path)
	if statErr != nil {
		return false, fmt.Errorf("%w: inspect instance directory: %v", ErrVolumeIO, statErr)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return false, fmt.Errorf(
			"%w: instance path is not a real directory",
			ErrVolumeOwnership,
		)
	}
	return false, nil
}

func writeOwnerMarker(instanceDir string, marker ownerMarker) error {
	return writeOwnerMarkerFile(filepath.Join(instanceDir, ownerMarkerName), marker)
}

func writeOwnerMarkerFile(path string, marker ownerMarker) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return fmt.Errorf("%w: create owner marker: %v", ErrVolumeIO, err)
	}
	encoder := json.NewEncoder(file)
	if err := encoder.Encode(marker); err != nil {
		file.Close()
		return fmt.Errorf("%w: encode owner marker: %v", ErrVolumeIO, err)
	}
	if err := file.Chmod(0o640); err != nil {
		file.Close()
		return fmt.Errorf("%w: set owner marker mode: %v", ErrVolumeIO, err)
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return fmt.Errorf("%w: sync owner marker: %v", ErrVolumeIO, err)
	}
	if err := file.Close(); err != nil {
		return fmt.Errorf("%w: close owner marker: %v", ErrVolumeIO, err)
	}
	return nil
}

func validateOwnerMarker(instanceDir string, expected ownerMarker) error {
	actual, err := readOwnerMarker(instanceDir)
	if err != nil {
		return err
	}
	if actual != expected {
		return fmt.Errorf(
			"%w: owner marker does not match allocation",
			ErrVolumeOwnership,
		)
	}
	return nil
}

func readOwnerMarker(instanceDir string) (ownerMarker, error) {
	return readOwnerMarkerFile(filepath.Join(instanceDir, ownerMarkerName))
}

func readOwnerMarkerFile(path string) (ownerMarker, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return ownerMarker{}, fmt.Errorf(
			"%w: owner marker is missing: %v",
			ErrVolumeOwnership,
			err,
		)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return ownerMarker{}, fmt.Errorf(
			"%w: owner marker is not a regular file",
			ErrVolumeOwnership,
		)
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return ownerMarker{}, fmt.Errorf("%w: read owner marker: %v", ErrVolumeIO, err)
	}
	var actual ownerMarker
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&actual); err != nil {
		return ownerMarker{}, fmt.Errorf(
			"%w: decode owner marker: %v",
			ErrVolumeOwnership,
			err,
		)
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return ownerMarker{}, fmt.Errorf(
			"%w: owner marker has trailing content",
			ErrVolumeOwnership,
		)
	}
	return actual, nil
}

func ensureDataDirectory(path string) error {
	err := os.Mkdir(path, 0o750)
	if err != nil && !errors.Is(err, os.ErrExist) {
		return fmt.Errorf("%w: create data directory: %v", ErrVolumeIO, err)
	}
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("%w: inspect data directory: %v", ErrVolumeIO, err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%w: data path is not a real directory", ErrVolumeOwnership)
	}
	if err := os.Chmod(path, 0o750); err != nil {
		return fmt.Errorf("%w: set data directory mode: %v", ErrVolumeIO, err)
	}
	return nil
}

func validateDataDirectory(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("%w: inspect data directory: %v", ErrVolumeIO, err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%w: data path is not a real directory", ErrVolumeOwnership)
	}
	return nil
}
