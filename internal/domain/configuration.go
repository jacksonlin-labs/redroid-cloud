package domain

import (
	"errors"
	"fmt"
	"time"
)

var (
	// ErrConfigurationUnchanged reports a reconfigure request whose merged
	// result equals the configuration the instance already runs.
	ErrConfigurationUnchanged = errors.New("configuration request changes nothing")
	// ErrQuotaShrinkRejected reports an attempt to shrink a persistent quota.
	// The controller cannot see how much of the volume is already written, so
	// shrinking is only offered through reset, which quarantines the data.
	ErrQuotaShrinkRejected = errors.New("persistent quota can only grow")
)

// InstanceHardware is the effective hardware envelope of one instance. Every
// field starts as a copy of the resource profile the instance was created from
// and can then be adjusted per instance without touching the shared catalog.
type InstanceHardware struct {
	CPUMillicores   int64       `json:"cpuMillicores"`
	MemoryBytes     int64       `json:"memoryBytes"`
	MemorySwapBytes int64       `json:"memorySwapBytes"`
	PidsLimit       int64       `json:"pidsLimit"`
	DiskBytes       int64       `json:"diskBytes"`
	InodeLimit      int64       `json:"inodeLimit"`
	Boot            BootProfile `json:"bootProfile"`
}

// Hardware limits mirror the Docker runtime allowlist so a configuration that
// validates here can always be turned into a container.
const (
	MaxCPUMillicores = 1_000_000
	MinMemoryBytes   = 256 << 20
	MaxMemoryBytes   = 1 << 50
	MaxPidsLimit     = 1_000_000
	MinDiskBytes     = 256 << 20
	MaxDiskBytes     = 1 << 50
	MinInodeLimit    = 1024
	MaxInodeLimit    = 1 << 40
)

func (hardware InstanceHardware) Validate() error {
	if hardware.CPUMillicores <= 0 ||
		hardware.CPUMillicores > MaxCPUMillicores ||
		hardware.CPUMillicores%1000 != 0 {
		return errors.New("CPU must be a whole number of cores")
	}
	if hardware.MemoryBytes < MinMemoryBytes ||
		hardware.MemoryBytes > MaxMemoryBytes {
		return errors.New("memory is outside the supported range")
	}
	if hardware.MemorySwapBytes < hardware.MemoryBytes ||
		hardware.MemorySwapBytes > MaxMemoryBytes {
		return errors.New("memory plus swap must not be below memory")
	}
	if hardware.PidsLimit <= 0 || hardware.PidsLimit > MaxPidsLimit {
		return errors.New("process limit is outside the supported range")
	}
	if hardware.DiskBytes < MinDiskBytes || hardware.DiskBytes > MaxDiskBytes {
		return errors.New("disk quota is outside the supported range")
	}
	if hardware.InodeLimit < MinInodeLimit || hardware.InodeLimit > MaxInodeLimit {
		return errors.New("inode quota is outside the supported range")
	}
	return hardware.Boot.Validate()
}

// Validate enforces the same boot allowlist the Docker runtime enforces, so a
// rejected display change never reaches container creation.
func (boot BootProfile) Validate() error {
	if boot.Width < 320 || boot.Width > 4096 ||
		boot.Height < 320 || boot.Height > 4096 {
		return errors.New("screen resolution is outside the supported range")
	}
	if boot.DPI < 120 || boot.DPI > 640 {
		return errors.New("screen density is outside the supported range")
	}
	if boot.FPS < 1 || boot.FPS > 120 {
		return errors.New("frame rate is outside the supported range")
	}
	if boot.GPUMode != "guest" && boot.GPUMode != "host" {
		return errors.New("GPU mode must be guest or host")
	}
	return nil
}

// InstanceConfigurationPatch carries a partial reconfigure request. A nil field
// keeps the value the instance already has; ResetToProfile first drops every
// per-instance hardware override so the remaining fields apply on top of the
// resource profile the instance was created from.
type InstanceConfigurationPatch struct {
	ResetToProfile  bool         `json:"resetToProfile,omitempty"`
	CPUMillicores   *int64       `json:"cpuMillicores,omitempty"`
	MemoryBytes     *int64       `json:"memoryBytes,omitempty"`
	MemorySwapBytes *int64       `json:"memorySwapBytes,omitempty"`
	PidsLimit       *int64       `json:"pidsLimit,omitempty"`
	DiskBytes       *int64       `json:"diskBytes,omitempty"`
	InodeLimit      *int64       `json:"inodeLimit,omitempty"`
	Boot            *BootProfile `json:"bootProfile,omitempty"`
	ProxyProfileID  *string      `json:"proxyProfileId,omitempty"`
	Publish         *bool        `json:"publish,omitempty"`
}

func (patch InstanceConfigurationPatch) Empty() bool {
	return !patch.ResetToProfile &&
		patch.CPUMillicores == nil &&
		patch.MemoryBytes == nil &&
		patch.MemorySwapBytes == nil &&
		patch.PidsLimit == nil &&
		patch.DiskBytes == nil &&
		patch.InodeLimit == nil &&
		patch.Boot == nil &&
		patch.ProxyProfileID == nil &&
		patch.Publish == nil
}

// InstanceConfiguration is the full configuration surface a reconfigure request
// can move. Identity, allocation and image are deliberately absent: they cannot
// change without becoming a different instance.
type InstanceConfiguration struct {
	Hardware       InstanceHardware `json:"hardware"`
	ProxyProfileID string           `json:"proxyProfileId"`
	Publish        bool             `json:"publish"`
}

// ConfigurationChange describes what a merged reconfigure request actually
// moves, which decides how the change reaches the running instance.
type ConfigurationChange struct {
	// Runtime marks fields baked into the container at creation time: CPU,
	// memory, swap, PID limit, boot profile and proxy. They only take effect
	// when the container is recreated.
	Runtime bool `json:"runtime"`
	// Quota marks disk or inode changes, applied to the XFS project quota.
	Quota bool `json:"quota"`
	// Publication marks a change to publication on the provider adb server,
	// handled on the control plane without touching the container.
	Publication bool `json:"publication"`
}

func (change ConfigurationChange) Empty() bool {
	return !change.Runtime && !change.Quota && !change.Publication
}

// RecreateRequired reports whether the container has to be removed and created
// again for the change to take effect.
func (change ConfigurationChange) RecreateRequired() bool {
	return change.Runtime
}

// Merge applies the patch to the configuration the instance runs today and
// returns the requested configuration plus what it changes. profile carries the
// resource profile values, used when the patch resets overrides.
func (patch InstanceConfigurationPatch) Merge(
	current InstanceConfiguration,
	profile InstanceHardware,
) (InstanceConfiguration, ConfigurationChange, error) {
	requested := current
	if patch.ResetToProfile {
		requested.Hardware = profile
	}
	assign(&requested.Hardware.CPUMillicores, patch.CPUMillicores)
	assign(&requested.Hardware.MemoryBytes, patch.MemoryBytes)
	assign(&requested.Hardware.MemorySwapBytes, patch.MemorySwapBytes)
	assign(&requested.Hardware.PidsLimit, patch.PidsLimit)
	assign(&requested.Hardware.DiskBytes, patch.DiskBytes)
	assign(&requested.Hardware.InodeLimit, patch.InodeLimit)
	if patch.Boot != nil {
		requested.Hardware.Boot = *patch.Boot
	}
	if patch.MemoryBytes != nil && patch.MemorySwapBytes == nil &&
		requested.Hardware.MemorySwapBytes < requested.Hardware.MemoryBytes {
		// Swap tracked memory before the change; keep tracking it instead of
		// failing a plain memory increase on an invariant the caller cannot see.
		requested.Hardware.MemorySwapBytes = requested.Hardware.MemoryBytes
	}
	if patch.ProxyProfileID != nil {
		requested.ProxyProfileID = *patch.ProxyProfileID
	}
	if patch.Publish != nil {
		requested.Publish = *patch.Publish
	}
	if requested.ProxyProfileID != "" &&
		!ValidIdentifier(requested.ProxyProfileID) {
		return InstanceConfiguration{}, ConfigurationChange{}, errors.New(
			"proxy profile ID is invalid",
		)
	}
	if err := requested.Hardware.Validate(); err != nil {
		return InstanceConfiguration{}, ConfigurationChange{}, err
	}
	if requested.Hardware.DiskBytes < current.Hardware.DiskBytes {
		return InstanceConfiguration{}, ConfigurationChange{}, fmt.Errorf(
			"%w: disk quota may not drop from %d to %d bytes",
			ErrQuotaShrinkRejected,
			current.Hardware.DiskBytes,
			requested.Hardware.DiskBytes,
		)
	}
	if requested.Hardware.InodeLimit < current.Hardware.InodeLimit {
		return InstanceConfiguration{}, ConfigurationChange{}, fmt.Errorf(
			"%w: inode quota may not drop from %d to %d",
			ErrQuotaShrinkRejected,
			current.Hardware.InodeLimit,
			requested.Hardware.InodeLimit,
		)
	}
	change := current.Diff(requested)
	if change.Empty() {
		return InstanceConfiguration{}, ConfigurationChange{}, ErrConfigurationUnchanged
	}
	return requested, change, nil
}

// Diff classifies how requested differs from the configuration in place.
func (current InstanceConfiguration) Diff(
	requested InstanceConfiguration,
) ConfigurationChange {
	return ConfigurationChange{
		Runtime: current.Hardware.CPUMillicores != requested.Hardware.CPUMillicores ||
			current.Hardware.MemoryBytes != requested.Hardware.MemoryBytes ||
			current.Hardware.MemorySwapBytes != requested.Hardware.MemorySwapBytes ||
			current.Hardware.PidsLimit != requested.Hardware.PidsLimit ||
			current.Hardware.Boot != requested.Hardware.Boot ||
			current.ProxyProfileID != requested.ProxyProfileID,
		Quota: current.Hardware.DiskBytes != requested.Hardware.DiskBytes ||
			current.Hardware.InodeLimit != requested.Hardware.InodeLimit,
		Publication: current.Publish != requested.Publish,
	}
}

func assign(target *int64, value *int64) {
	if value != nil {
		*target = *value
	}
}

// ReconfigureInput carries one configuration change request through the
// repository transaction that persists it.
type ReconfigureInput struct {
	InstanceID     string
	IdempotencyKey string
	RequestHash    string
	OperationID    string
	Patch          InstanceConfigurationPatch
	Capacity       CapacityPolicy
	RequestedAt    time.Time
}

// ReconfigureResult reports what the instance runs after the change and how the
// change reaches it. Operation is nil when the change needed no runtime work.
type ReconfigureResult struct {
	InstanceID    string                `json:"instanceId"`
	Configuration InstanceConfiguration `json:"configuration"`
	Change        ConfigurationChange   `json:"change"`
	Operation     *OperationTicket      `json:"operation,omitempty"`
}
