package domain

import (
	"errors"
	"fmt"
	"path/filepath"
)

var (
	ErrExecutionSpecNotFound = errors.New("instance execution spec not found")
	ErrInvalidExecutionSpec  = errors.New("invalid instance execution spec")
)

type BootProfile struct {
	Width   int    `json:"width"`
	Height  int    `json:"height"`
	DPI     int    `json:"dpi"`
	FPS     int    `json:"fps"`
	GPUMode string `json:"gpuMode"`
}

type InstanceExecutionSpec struct {
	InstanceID      string
	LogicalSerial   string
	ImageID         string
	ImageDigest     string
	ImageStatus     string
	ResourceStatus  string
	ProxyStatus     string
	ProxyMode       string
	ProxyConfig     ProxyConfig
	Publish         bool
	DataPath        string
	ADBPort         int
	ProjectID       int
	ContainerIP     string
	CPUMillicores   int64
	MemoryBytes     int64
	MemorySwapBytes int64
	PidsLimit       int64
	DiskBytes       int64
	InodeLimit      int64
	Boot            BootProfile
	// Device is nil for an instance without a device profile, which is every
	// instance that existed before profiles did. Nil has to keep meaning
	// "reDroid's own identity, unchanged".
	Device *DeviceAssignment
}

// DeviceAssignment is the profile an instance was created with, paired with the
// identifiers derived for that instance. Both halves travel together because
// neither is usable alone: the profile says which phone this claims to be, the
// identity says which one of them it is.
type DeviceAssignment struct {
	ProfileStatus string
	Profile       DeviceProfileSpec
	Identity      InstanceIdentity
}

// IdentityFile is what the image's apply-identity.sh consumes: the profile's
// property directives, plus the per-instance secure settings that neither a
// property nor a boot argument can carry. Today that is android_id alone - it
// lives in the settings provider, so it is emitted as a "secure" directive the
// script applies with `settings put secure` once the framework is up.
func (assignment DeviceAssignment) IdentityFile() string {
	file := assignment.Profile.IdentityFile()
	if assignment.Identity.AndroidID != "" {
		file += "secure android_id " + assignment.Identity.AndroidID + "\n"
	}
	return file
}

func (spec InstanceExecutionSpec) Validate(dataRoot string) error {
	expectedPath, err := DataPath(dataRoot, spec.InstanceID)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidExecutionSpec, err)
	}
	if spec.LogicalSerial == "" || spec.ImageID == "" || spec.ImageDigest == "" {
		return fmt.Errorf("%w: required identity is missing", ErrInvalidExecutionSpec)
	}
	if filepath.Clean(spec.DataPath) != expectedPath {
		return fmt.Errorf(
			"%w: allocated data path does not match instance",
			ErrInvalidExecutionSpec,
		)
	}
	if spec.ADBPort < 1024 || spec.ADBPort > 65535 || spec.ProjectID <= 0 {
		return fmt.Errorf("%w: allocation is invalid", ErrInvalidExecutionSpec)
	}
	if spec.CPUMillicores <= 0 ||
		spec.MemoryBytes <= 0 ||
		spec.MemorySwapBytes < spec.MemoryBytes ||
		spec.PidsLimit <= 0 ||
		spec.DiskBytes <= 0 ||
		spec.InodeLimit <= 0 {
		return fmt.Errorf("%w: resource profile is invalid", ErrInvalidExecutionSpec)
	}
	if !validImageStatus(spec.ImageStatus) ||
		!validRuntimeCatalogStatus(spec.ResourceStatus) ||
		(spec.ProxyStatus != "" && spec.ProxyStatus != "enabled" &&
			spec.ProxyStatus != "disabled") {
		return fmt.Errorf("%w: catalog status is invalid", ErrInvalidExecutionSpec)
	}
	if !spec.ProxyConfig.validForMode(spec.ProxyMode) {
		return fmt.Errorf(
			"%w: proxy mode %q has invalid configuration",
			ErrInvalidExecutionSpec,
			spec.ProxyMode,
		)
	}
	if spec.Boot.Width == 0 ||
		spec.Boot.Height == 0 ||
		spec.Boot.DPI == 0 ||
		spec.Boot.FPS == 0 ||
		spec.Boot.GPUMode == "" {
		return fmt.Errorf("%w: boot profile is incomplete", ErrInvalidExecutionSpec)
	}
	if spec.Device != nil {
		if !validRuntimeCatalogStatus(spec.Device.ProfileStatus) {
			return fmt.Errorf(
				"%w: device profile status is invalid",
				ErrInvalidExecutionSpec,
			)
		}
		if err := spec.Device.Profile.Validate(); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalidExecutionSpec, err)
		}
		if err := spec.Device.Identity.Validate(); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalidExecutionSpec, err)
		}
	}
	return nil
}

// ValidateContainerIP checks the address the host proxy router will key this
// instance's egress on.
//
// This is separate from Validate because only container creation needs it: the
// storage and quarantine steps work off the same spec and have nothing to do
// with networking. An address outside the managed subnet would be cut off by
// the router's fail-closed default, so it is better to refuse to build the
// container than to start it dark.
func (spec InstanceExecutionSpec) ValidateContainerIP(
	network InstanceNetworkPolicy,
) error {
	if err := network.Validate(); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidExecutionSpec, err)
	}
	if !network.Contains(spec.ContainerIP) || spec.ContainerIP == network.Gateway {
		return fmt.Errorf(
			"%w: container IP %q is not a managed address",
			ErrInvalidExecutionSpec,
			spec.ContainerIP,
		)
	}
	return nil
}
