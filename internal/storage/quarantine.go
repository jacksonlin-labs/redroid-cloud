package storage

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type QuarantineManager struct {
	dataRoot       string
	quarantineRoot string
}

func NewQuarantineManager(
	dataRoot string,
	quarantineRoot string,
) (*QuarantineManager, error) {
	cleanDataRoot, err := validateRealDirectoryRoot(dataRoot)
	if err != nil {
		return nil, fmt.Errorf("%w: data root: %v", ErrInvalidQuarantineSpec, err)
	}
	cleanQuarantineRoot, err := validateRealDirectoryRoot(quarantineRoot)
	if err != nil {
		return nil, fmt.Errorf(
			"%w: quarantine root: %v",
			ErrInvalidQuarantineSpec,
			err,
		)
	}
	if cleanDataRoot == cleanQuarantineRoot {
		return nil, fmt.Errorf(
			"%w: data and quarantine roots must differ",
			ErrInvalidQuarantineSpec,
		)
	}
	if pathContains(cleanDataRoot, cleanQuarantineRoot) ||
		pathContains(cleanQuarantineRoot, cleanDataRoot) {
		return nil, fmt.Errorf(
			"%w: data and quarantine roots must not be nested",
			ErrInvalidQuarantineSpec,
		)
	}
	return &QuarantineManager{
		dataRoot:       cleanDataRoot,
		quarantineRoot: cleanQuarantineRoot,
	}, nil
}

func (m *QuarantineManager) Move(spec QuarantineSpec) error {
	if err := spec.validate(m.dataRoot, m.quarantineRoot); err != nil {
		return err
	}
	sourceDir := filepath.Dir(spec.DataPath)
	targetDir := spec.QuarantinePath
	sourceExists, err := pathExists(sourceDir)
	if err != nil {
		return fmt.Errorf("%w: inspect source: %v", ErrQuarantineIO, err)
	}
	targetExists, err := pathExists(targetDir)
	if err != nil {
		return fmt.Errorf("%w: inspect target: %v", ErrQuarantineIO, err)
	}
	if targetExists {
		if err := validateOwnedTree(
			targetDir,
			filepath.Join(targetDir, "data"),
			spec.InstanceID,
			spec.ProjectID,
		); err != nil {
			return err
		}
		if sourceExists {
			return fmt.Errorf(
				"%w: source and target both exist",
				ErrQuarantineConflict,
			)
		}
		return nil
	}
	if !sourceExists {
		return fmt.Errorf(
			"%w: source and target are both absent",
			ErrQuarantineConflict,
		)
	}
	if err := validateOwnedTree(
		sourceDir,
		spec.DataPath,
		spec.InstanceID,
		spec.ProjectID,
	); err != nil {
		return err
	}
	parent := filepath.Dir(targetDir)
	if err := ensureQuarantineParent(parent); err != nil {
		return err
	}
	if exists, err := pathExists(targetDir); err != nil {
		return fmt.Errorf("%w: recheck target: %v", ErrQuarantineIO, err)
	} else if exists {
		return fmt.Errorf(
			"%w: target appeared before rename",
			ErrQuarantineConflict,
		)
	}
	if err := os.Rename(sourceDir, targetDir); err != nil {
		return fmt.Errorf("%w: atomic rename: %v", ErrQuarantineIO, err)
	}
	if err := syncDirectory(m.dataRoot); err != nil {
		return err
	}
	if err := syncDirectory(parent); err != nil {
		return err
	}
	return nil
}

func (m *QuarantineManager) Cleanup(spec QuarantineSpec) error {
	if err := spec.validate(m.dataRoot, m.quarantineRoot); err != nil {
		return err
	}
	targetDir := spec.QuarantinePath
	tombstone := targetDir + ".deleting"
	sidecar := tombstone + ".owner.json"
	expected := ownerMarker{
		SchemaVersion: 1,
		InstanceID:    spec.InstanceID,
		ProjectID:     spec.ProjectID,
	}
	sourceDir := filepath.Dir(spec.DataPath)
	if sourceExists, err := pathExists(sourceDir); err != nil {
		return fmt.Errorf("%w: inspect active source: %v", ErrQuarantineIO, err)
	} else if sourceExists {
		replacement, markerErr := readOwnerMarker(sourceDir)
		if markerErr != nil {
			return markerErr
		}
		if replacement.SchemaVersion != 1 ||
			replacement.InstanceID != spec.InstanceID ||
			replacement.ProjectID <= 0 {
			return fmt.Errorf(
				"%w: active source is not an owned replacement",
				ErrVolumeOwnership,
			)
		}
		if replacement.ProjectID == spec.ProjectID {
			return fmt.Errorf(
				"%w: active source still uses quarantined project",
				ErrQuarantineConflict,
			)
		}
		if err := validateOwnedTree(
			sourceDir,
			spec.DataPath,
			replacement.InstanceID,
			replacement.ProjectID,
		); err != nil {
			return err
		}
	}
	targetExists, err := pathExists(targetDir)
	if err != nil {
		return fmt.Errorf("%w: inspect cleanup target: %v", ErrQuarantineIO, err)
	}
	tombstoneExists, err := pathExists(tombstone)
	if err != nil {
		return fmt.Errorf("%w: inspect cleanup tombstone: %v", ErrQuarantineIO, err)
	}
	sidecarExists, err := pathExists(sidecar)
	if err != nil {
		return fmt.Errorf("%w: inspect cleanup sidecar: %v", ErrQuarantineIO, err)
	}
	if targetExists && tombstoneExists {
		return fmt.Errorf(
			"%w: target and cleanup tombstone both exist",
			ErrQuarantineConflict,
		)
	}
	if targetExists && sidecarExists {
		return fmt.Errorf(
			"%w: target and cleanup sidecar both exist",
			ErrQuarantineConflict,
		)
	}
	if targetExists {
		if err := validateOwnedTree(
			targetDir,
			filepath.Join(targetDir, "data"),
			spec.InstanceID,
			spec.ProjectID,
		); err != nil {
			return err
		}
		if err := os.Rename(targetDir, tombstone); err != nil {
			return fmt.Errorf("%w: create cleanup tombstone: %v", ErrQuarantineIO, err)
		}
		tombstoneExists = true
	}
	if !tombstoneExists {
		if sidecarExists {
			actual, err := readOwnerMarkerFile(sidecar)
			if err != nil {
				return err
			}
			if actual != expected {
				return fmt.Errorf(
					"%w: cleanup sidecar does not match quarantine",
					ErrVolumeOwnership,
				)
			}
			if err := os.Remove(sidecar); err != nil {
				return fmt.Errorf(
					"%w: remove completed cleanup sidecar: %v",
					ErrQuarantineIO,
					err,
				)
			}
		}
		return syncDirectory(filepath.Dir(targetDir))
	}
	if sidecarExists {
		actual, err := readOwnerMarkerFile(sidecar)
		if err != nil {
			return err
		}
		if actual != expected {
			return fmt.Errorf(
				"%w: cleanup sidecar does not match quarantine",
				ErrVolumeOwnership,
			)
		}
	} else {
		if err := validateOwnedTree(
			tombstone,
			filepath.Join(tombstone, "data"),
			spec.InstanceID,
			spec.ProjectID,
		); err != nil {
			return err
		}
		if err := writeOwnerMarkerFile(sidecar, expected); err != nil {
			return err
		}
		if err := syncDirectory(filepath.Dir(targetDir)); err != nil {
			return err
		}
	}
	if filepath.Clean(tombstone) != filepath.Clean(spec.QuarantinePath)+".deleting" {
		return fmt.Errorf("%w: cleanup tombstone is unsafe", ErrInvalidQuarantineSpec)
	}
	if err := os.RemoveAll(tombstone); err != nil {
		return fmt.Errorf("%w: remove cleanup tombstone: %v", ErrQuarantineIO, err)
	}
	if err := os.Remove(sidecar); err != nil {
		return fmt.Errorf("%w: remove cleanup sidecar: %v", ErrQuarantineIO, err)
	}
	return syncDirectory(filepath.Dir(targetDir))
}

func pathContains(parent, child string) bool {
	relative, err := filepath.Rel(parent, child)
	return err == nil &&
		relative != "." &&
		relative != ".." &&
		!filepath.IsAbs(relative) &&
		!strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func validateRealDirectoryRoot(path string) (string, error) {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) || clean == string(filepath.Separator) {
		return "", errors.New("root is unsafe")
	}
	info, err := os.Lstat(clean)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("root is not a real directory")
	}
	resolved, err := filepath.EvalSymlinks(clean)
	if err != nil || resolved != clean {
		return "", errors.New("root contains a symbolic link")
	}
	return clean, nil
}

func ensureQuarantineParent(path string) error {
	err := os.Mkdir(path, 0o750)
	if err != nil && !errors.Is(err, os.ErrExist) {
		return fmt.Errorf("%w: create quarantine parent: %v", ErrQuarantineIO, err)
	}
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf(
			"%w: quarantine parent is not a real directory",
			ErrQuarantineConflict,
		)
	}
	return nil
}

func validateOwnedTree(
	instanceDir string,
	dataPath string,
	instanceID string,
	projectID int,
) error {
	info, err := os.Lstat(instanceDir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf(
			"%w: owned tree root is not a real directory",
			ErrVolumeOwnership,
		)
	}
	if err := validateOwnerMarker(instanceDir, ownerMarker{
		SchemaVersion: 1,
		InstanceID:    instanceID,
		ProjectID:     projectID,
	}); err != nil {
		return err
	}
	return validateDataDirectory(dataPath)
}

func pathExists(path string) (bool, error) {
	_, err := os.Lstat(path)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return false, err
}

func syncDirectory(path string) error {
	directory, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("%w: open directory for sync: %v", ErrQuarantineIO, err)
	}
	defer directory.Close()
	if err := directory.Sync(); err != nil {
		return fmt.Errorf("%w: sync directory: %v", ErrQuarantineIO, err)
	}
	return nil
}
