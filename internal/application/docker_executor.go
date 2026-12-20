package application

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type InstanceExecutionSpecRepository interface {
	LoadInstanceExecutionSpec(
		context.Context,
		string,
	) (domain.InstanceExecutionSpec, error)
}

// EgressSyncer republishes the host proxy router's view of instance egress.
//
// The router is fail closed, so a container that exists without a rule has no
// network at all. Syncing inside the create step - between create and start -
// is what keeps a new instance from booting dark, and syncing after remove is
// what stops a deleted instance's rule from outliving it.
type EgressSyncer interface {
	Sync(context.Context) (bool, error)
}

type DockerRuntime interface {
	CreateContainer(context.Context, docker.ContainerSpec) (docker.CreateResult, error)
	StartContainer(context.Context, docker.OwnedContainerRef) error
	StopContainer(context.Context, docker.OwnedContainerRef, time.Duration) error
	RemoveContainer(context.Context, docker.OwnedContainerRef) error
	ExecInContainer(context.Context, docker.OwnedContainerRef, docker.ExecSpec) (docker.ExecResult, error)
}

// VolumeValidator confirms an instance's data directory is the one the
// Controller prepared for it.
type VolumeValidator interface {
	Validate(storage.VolumeSpec) error
}

type DockerStepExecutor struct {
	volumes     VolumeValidator
	specs       InstanceExecutionSpecRepository
	runtime     DockerRuntime
	egress      EgressSyncer
	dataRoot    string
	network     domain.InstanceNetworkPolicy
	stopTimeout time.Duration
	adbKeys     []byte
	// sleep waits between key-refresh attempts; tests replace it.
	sleep func(context.Context, time.Duration) error
}

func NewDockerStepExecutor(
	specs InstanceExecutionSpecRepository,
	runtime DockerRuntime,
	egress EgressSyncer,
	dataRoot string,
	network domain.InstanceNetworkPolicy,
	stopTimeout time.Duration,
) (*DockerStepExecutor, error) {
	if specs == nil || runtime == nil || egress == nil {
		return nil, errors.New(
			"execution spec repository, Docker runtime and egress syncer are required",
		)
	}
	if _, err := domain.DataPath(dataRoot, "policy-check"); err != nil ||
		stopTimeout <= 0 ||
		stopTimeout%time.Second != 0 {
		return nil, errors.New("Docker executor policy is invalid")
	}
	if err := network.Validate(); err != nil {
		return nil, err
	}
	return &DockerStepExecutor{
		specs:       specs,
		runtime:     runtime,
		egress:      egress,
		dataRoot:    dataRoot,
		network:     network,
		stopTimeout: stopTimeout,
	}, nil
}

// WithVolumeValidator makes create and start refuse an instance whose data
// directory is missing or not marked as the Controller's.
//
// Docker's legacy bind mounts create a missing source directory, owned by root
// and without the owner marker. That is how three instances kept running for
// weeks after /srv/redroid-pilot/instances was wiped on 2026-08-25 - and then
// could never be deleted, because quarantining requires the marker. Failing
// here surfaces the problem on the step that would have hidden it.
func (e *DockerStepExecutor) WithVolumeValidator(volumes VolumeValidator) *DockerStepExecutor {
	e.volumes = volumes
	return e
}

func (e *DockerStepExecutor) validateVolume(spec domain.InstanceExecutionSpec) error {
	if e.volumes == nil {
		return nil
	}
	return classifyStorageExecutionError(e.volumes.Validate(storage.VolumeSpec{
		InstanceID: spec.InstanceID,
		DataPath:   spec.DataPath,
		ProjectID:  spec.ProjectID,
	}))
}

// WithADBKeys makes every start refresh /data/misc/adb/adb_keys inside the
// container. The Controller can seed the file only while it owns a fresh data
// directory; after the first boot Android owns /data/misc/adb, so a rebuild,
// reset-less restart or a key added later never reached the device.
// On 2026-09-25 that failed every rebuild after a power loss (VOLUME_IO) and
// left a device-profile instance unauthorized to the provider adb server.
func (e *DockerStepExecutor) WithADBKeys(keys []byte) *DockerStepExecutor {
	e.adbKeys = append([]byte(nil), keys...)
	return e
}

// refreshADBKeysScript runs as root in the container. It rewrites the file only
// when it differs, keeps Android's owner and mode, and restarts adbd so a
// running daemon reads it; before init's property service is up adbd has not
// started yet and will read the new file itself.
const refreshADBKeysScript = `set -e
dir=/data/misc/adb
file=$dir/adb_keys
want=$(echo "$RC_ADB_KEYS" | base64 -d)
if [ -f "$file" ] && [ "$(cat "$file")" = "$want" ]; then
  echo unchanged
  exit 0
fi
mkdir -p "$dir"
printf '%s\n' "$want" > "$file.rc-new"
chown 1000:2000 "$file.rc-new"
chmod 0640 "$file.rc-new"
mv "$file.rc-new" "$file"
if setprop ctl.restart adbd 2>/dev/null; then
  echo updated
else
  echo updated-before-init
fi`

// Right after start the container is still in Android's first-stage init and
// /system/bin/sh does not exist yet ("exec /system/bin/sh: no such file or
// directory", seen on LAN within the first second); the refresh waits for it.
const adbKeysShellWait = 60 * time.Second

func shellNotReady(result docker.ExecResult) bool {
	return result.ExitCode == 126 || result.ExitCode == 127 ||
		strings.Contains(result.Output, "no such file or directory")
}

func (e *DockerStepExecutor) refreshADBKeys(
	ctx context.Context,
	ref docker.OwnedContainerRef,
) error {
	sleep := e.sleep
	if sleep == nil {
		sleep = sleepContext
	}
	deadline := time.Now().Add(adbKeysShellWait)
	for {
		result, err := e.runtime.ExecInContainer(ctx, ref, docker.ExecSpec{
			Cmd: []string{"/system/bin/sh", "-c", refreshADBKeysScript},
			Env: []string{
				"RC_ADB_KEYS=" + base64.StdEncoding.EncodeToString(e.adbKeys),
			},
		})
		if err != nil {
			return err
		}
		if result.ExitCode == 0 {
			return nil
		}
		output := strings.TrimSpace(result.Output)
		if !shellNotReady(result) {
			return fmt.Errorf(
				"%w: refresh adb_keys exited %d: %s",
				docker.ErrRuntimeRejected,
				result.ExitCode,
				output,
			)
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf(
				"%w: container shell not ready after %s: %s",
				docker.ErrRuntimeUnavailable,
				adbKeysShellWait,
				output,
			)
		}
		if err := sleep(ctx, time.Second); err != nil {
			return err
		}
	}
}

func sleepContext(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (e *DockerStepExecutor) Execute(
	ctx context.Context,
	operation domain.ClaimedOperation,
) error {
	ref := docker.OwnedContainerRef{
		ID:         "redroid-" + operation.InstanceID,
		InstanceID: operation.InstanceID,
	}
	var err error
	switch operation.Step {
	case domain.StepCreateContainer:
		spec, loadErr := e.specs.LoadInstanceExecutionSpec(ctx, operation.InstanceID)
		if loadErr != nil {
			return classifyDockerExecutionError(loadErr)
		}
		containerSpec, buildErr := BuildContainerSpec(spec, e.dataRoot, e.network)
		if buildErr != nil {
			return classifyDockerExecutionError(buildErr)
		}
		if volumeErr := e.validateVolume(spec); volumeErr != nil {
			return volumeErr
		}
		// Before the container exists, so it is in place for the first boot.
		// Create is the right and only place: a plain start never touches
		// /data, and every path that does - create, reconfigure, and the reset
		// that quarantines it - runs this step.
		if writeErr := WriteIdentityFile(spec, e.dataRoot); writeErr != nil {
			return classifyDockerExecutionError(writeErr)
		}
		if _, err = e.runtime.CreateContainer(ctx, containerSpec); err != nil {
			break
		}
		// Publish the rule before the start step runs, or the instance boots
		// into the router's fail-closed default.
		if _, err = e.egress.Sync(ctx); err != nil {
			break
		}
	case domain.StepStartContainer:
		if e.volumes != nil {
			spec, loadErr := e.specs.LoadInstanceExecutionSpec(ctx, operation.InstanceID)
			if loadErr != nil {
				return classifyDockerExecutionError(loadErr)
			}
			if volumeErr := e.validateVolume(spec); volumeErr != nil {
				return volumeErr
			}
		}
		if err = e.runtime.StartContainer(ctx, ref); err != nil {
			break
		}
		if len(e.adbKeys) > 0 {
			err = e.refreshADBKeys(ctx, ref)
		}
	case domain.StepStopContainer:
		err = e.runtime.StopContainer(ctx, ref, e.stopTimeout)
	case domain.StepRemoveContainer:
		if err = e.runtime.RemoveContainer(ctx, ref); err != nil {
			break
		}
		// Retiring the rule here is also what lets the address be reused; the
		// syncer will not release it while the config still names it.
		_, err = e.egress.Sync(ctx)
	default:
		return &ExecutionError{
			Code:      "STEP_ADAPTER_NOT_CONFIGURED",
			Retryable: false,
			Err:       fmt.Errorf("step %q is not a Docker step", operation.Step),
		}
	}
	return classifyDockerExecutionError(err)
}

func BuildContainerSpec(
	spec domain.InstanceExecutionSpec,
	dataRoot string,
	network domain.InstanceNetworkPolicy,
) (docker.ContainerSpec, error) {
	if err := spec.Validate(dataRoot); err != nil {
		return docker.ContainerSpec{}, err
	}
	if err := spec.ValidateContainerIP(network); err != nil {
		return docker.ContainerSpec{}, err
	}
	if spec.ImageStatus != "approved" ||
		spec.ResourceStatus != "approved" ||
		(spec.ProxyStatus != "" && spec.ProxyStatus != "enabled") {
		return docker.ContainerSpec{}, domain.ErrCatalogNotApproved
	}
	// Device profiles ship blocked on purpose: a model paired with the wrong
	// build ID is itself a detectable inconsistency, so one has to be reviewed
	// against a real device before an instance may boot with it.
	var device *docker.DeviceSpec
	if spec.Device != nil {
		if spec.Device.ProfileStatus != "approved" {
			return docker.ContainerSpec{}, domain.ErrCatalogNotApproved
		}
		device = &docker.DeviceSpec{
			Profile:  spec.Device.Profile,
			Identity: spec.Device.Identity,
		}
	}
	return docker.ContainerSpec{
		InstanceID:      spec.InstanceID,
		LogicalSerial:   spec.LogicalSerial,
		ImageID:         spec.ImageID,
		ImageDigest:     spec.ImageDigest,
		DataPath:        spec.DataPath,
		ADBPort:         spec.ADBPort,
		ContainerIP:     spec.ContainerIP,
		CPUMillicores:   spec.CPUMillicores,
		MemoryBytes:     spec.MemoryBytes,
		MemorySwapBytes: spec.MemorySwapBytes,
		PidsLimit:       spec.PidsLimit,
		Boot: docker.BootProfile{
			Width:   spec.Boot.Width,
			Height:  spec.Boot.Height,
			DPI:     spec.Boot.DPI,
			FPS:     spec.Boot.FPS,
			GPUMode: spec.Boot.GPUMode,
		},
		Device: device,
	}, nil
}

func classifyDockerExecutionError(err error) error {
	if err == nil {
		return nil
	}
	for _, mapping := range []struct {
		target    error
		code      string
		retryable bool
	}{
		{docker.ErrRuntimeUnavailable, "DOCKER_UNAVAILABLE", true},
		{docker.ErrRuntimeNotFound, "DOCKER_NOT_FOUND", false},
		{docker.ErrRuntimeConflict, "DOCKER_CONFLICT", false},
		{docker.ErrRuntimeOwnership, "DOCKER_OWNERSHIP", false},
		{docker.ErrRuntimeRejected, "DOCKER_REJECTED", false},
		{docker.ErrInvalidRuntimeSpec, "DOCKER_SPEC_INVALID", false},
		{domain.ErrExecutionSpecNotFound, "EXECUTION_SPEC_NOT_FOUND", false},
		{domain.ErrCatalogNotApproved, "CATALOG_NOT_APPROVED", false},
		{domain.ErrInvalidExecutionSpec, "EXECUTION_SPEC_INVALID", false},
	} {
		if errors.Is(err, mapping.target) {
			return &ExecutionError{
				Code:      mapping.code,
				Retryable: mapping.retryable,
				Err:       err,
			}
		}
	}
	return &ExecutionError{
		Code:      "DOCKER_EXECUTION_FAILED",
		Retryable: false,
		Err:       err,
	}
}
