package storage

import (
	"errors"
	"fmt"
	"path/filepath"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

var (
	ErrInvalidVolumeSpec     = errors.New("invalid volume spec")
	ErrVolumeOwnership       = errors.New("volume ownership validation failed")
	ErrVolumeIO              = errors.New("volume filesystem operation failed")
	ErrInvalidQuotaSpec      = errors.New("invalid XFS quota spec")
	ErrQuotaCommand          = errors.New("XFS quota command failed")
	ErrQuotaPreflight        = errors.New("XFS project quota preflight failed")
	ErrInvalidQuarantineSpec = errors.New("invalid quarantine filesystem spec")
	ErrQuarantineConflict    = errors.New("quarantine filesystem state conflict")
	ErrQuarantineIO          = errors.New("quarantine filesystem operation failed")
)

type VolumeSpec struct {
	InstanceID string
	DataPath   string
	ProjectID  int
}

type QuotaSpec struct {
	VolumeSpec
	BlockHardBytes int64
	InodeHardLimit int64
}

type QuarantineSpec struct {
	VolumeSpec
	OperationID    string
	QuarantinePath string
}

func (spec VolumeSpec) validate(dataRoot string) error {
	expected, err := domain.DataPath(dataRoot, spec.InstanceID)
	if err != nil ||
		filepath.Clean(spec.DataPath) != expected ||
		spec.ProjectID <= 0 {
		return fmt.Errorf("%w: identity, path, or project ID is invalid", ErrInvalidVolumeSpec)
	}
	return nil
}

func (spec QuotaSpec) validate(dataRoot string) error {
	if err := spec.VolumeSpec.validate(dataRoot); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidQuotaSpec, err)
	}
	if spec.BlockHardBytes <= 0 || spec.InodeHardLimit <= 0 {
		return fmt.Errorf("%w: hard limits must be positive", ErrInvalidQuotaSpec)
	}
	return nil
}

func (spec QuarantineSpec) validate(dataRoot, quarantineRoot string) error {
	if err := spec.VolumeSpec.validate(dataRoot); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidQuarantineSpec, err)
	}
	expected, err := domain.QuarantinePath(
		quarantineRoot,
		spec.InstanceID,
		spec.OperationID,
	)
	if err != nil || filepath.Clean(spec.QuarantinePath) != expected {
		return fmt.Errorf(
			"%w: quarantine path does not match operation",
			ErrInvalidQuarantineSpec,
		)
	}
	return nil
}
