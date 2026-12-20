package application

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type fakeExecutionSpecs struct {
	spec domain.InstanceExecutionSpec
	err  error
}

func (f fakeExecutionSpecs) LoadInstanceExecutionSpec(
	context.Context,
	string,
) (domain.InstanceExecutionSpec, error) {
	return f.spec, f.err
}

type fakeDockerRuntime struct {
	created *docker.ContainerSpec
	started *docker.OwnedContainerRef
	stopped *docker.OwnedContainerRef
	removed *docker.OwnedContainerRef
	timeout time.Duration
	err     error
	execs   []docker.ExecSpec
	execRes docker.ExecResult
	execErr error
	// execQueue, when set, answers successive execs in order.
	execQueue []docker.ExecResult
}

func (f *fakeDockerRuntime) ExecInContainer(
	_ context.Context,
	_ docker.OwnedContainerRef,
	spec docker.ExecSpec,
) (docker.ExecResult, error) {
	f.execs = append(f.execs, spec)
	if len(f.execQueue) > 0 {
		next := f.execQueue[0]
		f.execQueue = f.execQueue[1:]
		return next, f.execErr
	}
	return f.execRes, f.execErr
}

func (f *fakeDockerRuntime) CreateContainer(
	_ context.Context,
	spec docker.ContainerSpec,
) (docker.CreateResult, error) {
	f.created = &spec
	return docker.CreateResult{ContainerID: "container-1", Created: true}, f.err
}

func (f *fakeDockerRuntime) StartContainer(
	_ context.Context,
	ref docker.OwnedContainerRef,
) error {
	f.started = &ref
	return f.err
}

func (f *fakeDockerRuntime) StopContainer(
	_ context.Context,
	ref docker.OwnedContainerRef,
	timeout time.Duration,
) error {
	f.stopped = &ref
	f.timeout = timeout
	return f.err
}

func (f *fakeDockerRuntime) RemoveContainer(
	_ context.Context,
	ref docker.OwnedContainerRef,
) error {
	f.removed = &ref
	return f.err
}

func validExecutionSpec() domain.InstanceExecutionSpec {
	return domain.InstanceExecutionSpec{
		InstanceID:      "ins-one",
		LogicalSerial:   "rd-one",
		ImageID:         "android-14",
		ImageDigest:     "redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		ImageStatus:     "approved",
		ResourceStatus:  "approved",
		ProxyStatus:     "enabled",
		ProxyMode:       "none",
		DataPath:        "/srv/redroid/instances/ins-one/data",
		ADBPort:         56000,
		ProjectID:       20000,
		ContainerIP:     "172.20.0.9",
		CPUMillicores:   2000,
		MemoryBytes:     2 << 30,
		MemorySwapBytes: 2 << 30,
		PidsLimit:       4096,
		DiskBytes:       10 << 30,
		InodeLimit:      1_000_000,
		Boot: domain.BootProfile{
			Width: 1080, Height: 1920, DPI: 420, FPS: 60, GPUMode: "guest",
		},
	}
}

func testNetworkPolicy() domain.InstanceNetworkPolicy {
	return domain.InstanceNetworkPolicy{
		Name:    "redroid-net",
		Subnet:  "172.20.0.0/16",
		Gateway: "172.20.0.1",
		HostMin: 2,
		HostMax: 254,
	}
}

// recordingEgress stands in for the host proxy router sync.
type recordingEgress struct {
	calls int
	err   error
}

func (egress *recordingEgress) Sync(context.Context) (bool, error) {
	egress.calls++
	return true, egress.err
}

func newDockerExecutor(
	t *testing.T,
	specs InstanceExecutionSpecRepository,
	runtime DockerRuntime,
) *DockerStepExecutor {
	t.Helper()
	return newDockerExecutorWithEgress(t, specs, runtime, &recordingEgress{})
}

func newDockerExecutorWithEgress(
	t *testing.T,
	specs InstanceExecutionSpecRepository,
	runtime DockerRuntime,
	egress EgressSyncer,
) *DockerStepExecutor {
	t.Helper()
	executor, err := NewDockerStepExecutor(
		specs,
		runtime,
		egress,
		"/srv/redroid/instances",
		testNetworkPolicy(),
		30*time.Second,
	)
	if err != nil {
		t.Fatalf("NewDockerStepExecutor() error = %v", err)
	}
	return executor
}

func TestDockerStepExecutorCreatesFromJoinedExecutionSpec(t *testing.T) {
	runtime := &fakeDockerRuntime{}
	executor := newDockerExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
	)
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepCreateContainer,
	})
	if err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if runtime.created == nil {
		t.Fatal("CreateContainer() was not called")
	}
	if runtime.created.ImageDigest != validExecutionSpec().ImageDigest ||
		runtime.created.ADBPort != 56000 ||
		runtime.created.Boot.GPUMode != "guest" {
		t.Fatalf("container spec = %#v", *runtime.created)
	}
}

func TestDockerStepExecutorMapsLifecycleRefsDeterministically(t *testing.T) {
	tests := []struct {
		step domain.OperationStep
		ref  func(*fakeDockerRuntime) *docker.OwnedContainerRef
	}{
		{domain.StepStartContainer, func(runtime *fakeDockerRuntime) *docker.OwnedContainerRef {
			return runtime.started
		}},
		{domain.StepStopContainer, func(runtime *fakeDockerRuntime) *docker.OwnedContainerRef {
			return runtime.stopped
		}},
		{domain.StepRemoveContainer, func(runtime *fakeDockerRuntime) *docker.OwnedContainerRef {
			return runtime.removed
		}},
	}
	for _, test := range tests {
		t.Run(string(test.step), func(t *testing.T) {
			runtime := &fakeDockerRuntime{}
			executor := newDockerExecutor(
				t,
				fakeExecutionSpecs{err: errors.New("must not load spec")},
				runtime,
			)
			err := executor.Execute(context.Background(), domain.ClaimedOperation{
				InstanceID: "ins-one",
				Step:       test.step,
			})
			if err != nil {
				t.Fatalf("Execute() error = %v", err)
			}
			ref := test.ref(runtime)
			if ref == nil ||
				ref.ID != "redroid-ins-one" ||
				ref.InstanceID != "ins-one" {
				t.Fatalf("owned ref = %#v", ref)
			}
			if test.step == domain.StepStopContainer &&
				runtime.timeout != 30*time.Second {
				t.Fatalf("stop timeout = %s", runtime.timeout)
			}
		})
	}
}

func TestDockerStepExecutorFailsClosedForNonDockerStep(t *testing.T) {
	executor := newDockerExecutor(
		t,
		fakeExecutionSpecs{},
		&fakeDockerRuntime{},
	)
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepApplyQuota,
	})
	var executionErr *ExecutionError
	if !errors.As(err, &executionErr) ||
		executionErr.Code != "STEP_ADAPTER_NOT_CONFIGURED" ||
		executionErr.Retryable {
		t.Fatalf("Execute() error = %#v", err)
	}
}

func TestDockerStepExecutorUsesStableRetryClassification(t *testing.T) {
	tests := []struct {
		name      string
		err       error
		code      string
		retryable bool
	}{
		{"unavailable", docker.ErrRuntimeUnavailable, "DOCKER_UNAVAILABLE", true},
		{"ownership", docker.ErrRuntimeOwnership, "DOCKER_OWNERSHIP", false},
		{"catalog", domain.ErrCatalogNotApproved, "CATALOG_NOT_APPROVED", false},
		{"missing spec", domain.ErrExecutionSpecNotFound, "EXECUTION_SPEC_NOT_FOUND", false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			runtime := &fakeDockerRuntime{err: test.err}
			specs := fakeExecutionSpecs{spec: validExecutionSpec()}
			if errors.Is(test.err, domain.ErrCatalogNotApproved) ||
				errors.Is(test.err, domain.ErrExecutionSpecNotFound) {
				specs.err = test.err
			}
			executor := newDockerExecutor(t, specs, runtime)
			err := executor.Execute(context.Background(), domain.ClaimedOperation{
				InstanceID: "ins-one",
				Step:       domain.StepCreateContainer,
			})
			var executionErr *ExecutionError
			if !errors.As(err, &executionErr) ||
				executionErr.Code != test.code ||
				executionErr.Retryable != test.retryable {
				t.Fatalf("Execute() error = %#v", err)
			}
		})
	}
}

func TestBuildContainerSpecRejectsCatalogDriftAndUnsupportedProxy(t *testing.T) {
	for _, mutate := range []func(*domain.InstanceExecutionSpec){
		func(spec *domain.InstanceExecutionSpec) { spec.ImageStatus = "deprecated" },
		func(spec *domain.InstanceExecutionSpec) { spec.ProxyStatus = "disabled" },
		func(spec *domain.InstanceExecutionSpec) { spec.DataPath = "/tmp/wrong" },
	} {
		spec := validExecutionSpec()
		mutate(&spec)
		if _, err := BuildContainerSpec(
			spec,
			"/srv/redroid/instances",
			testNetworkPolicy(),
		); err == nil {
			t.Fatal("BuildContainerSpec() accepted unsafe execution spec")
		}
	}
}

// The proxy profile no longer reaches the container at all - it is expressed as
// a host router rule keyed on this address instead.
func TestBuildContainerSpecCarriesTheAllocatedAddress(t *testing.T) {
	spec := validExecutionSpec()
	spec.ProxyMode = "http"
	spec.ProxyConfig = domain.ProxyConfig{
		Host: "proxy.example.com", Port: 8080,
		BypassHosts: []string{"localhost", "*.internal.example.com"},
	}
	containerSpec, err := BuildContainerSpec(
		spec,
		"/srv/redroid/instances",
		testNetworkPolicy(),
	)
	if err != nil {
		t.Fatalf("BuildContainerSpec() error = %v", err)
	}
	if containerSpec.ContainerIP != "172.20.0.9" {
		t.Fatalf("ContainerIP = %q", containerSpec.ContainerIP)
	}
}

func TestBuildContainerSpecRejectsAddressOutsideTheManagedSubnet(t *testing.T) {
	spec := validExecutionSpec()
	spec.ContainerIP = "10.9.9.9"
	if _, err := BuildContainerSpec(
		spec,
		"/srv/redroid/instances",
		testNetworkPolicy(),
	); !errors.Is(err, domain.ErrInvalidExecutionSpec) {
		t.Fatalf("BuildContainerSpec() error = %v", err)
	}
}

// A container with no router rule has no network, so the rule has to be
// published between create and start rather than on the next reconcile tick.
func TestDockerStepExecutorPublishesEgressBeforeStart(t *testing.T) {
	egress := &recordingEgress{}
	runtime := &fakeDockerRuntime{}
	executor := newDockerExecutorWithEgress(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
		egress,
	)
	if err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepCreateContainer,
	}); err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if egress.calls != 1 {
		t.Fatalf("egress sync calls = %d", egress.calls)
	}
}

func TestDockerStepExecutorFailsCreateWhenEgressCannotBePublished(t *testing.T) {
	egress := &recordingEgress{err: errors.New("router unreachable")}
	executor := newDockerExecutorWithEgress(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		&fakeDockerRuntime{},
		egress,
	)
	if err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepCreateContainer,
	}); err == nil {
		t.Fatal("create succeeded without a published egress rule")
	}
}

type fakeVolumeValidator struct {
	err   error
	specs []storage.VolumeSpec
}

func (fake *fakeVolumeValidator) Validate(spec storage.VolumeSpec) error {
	fake.specs = append(fake.specs, spec)
	return fake.err
}

// A missing or unmarked data directory stops create and start before Docker
// sees them: Docker would otherwise create an empty, root-owned directory and
// the instance would run on data the Controller can never quarantine.
func TestDockerStepExecutorRefusesAnUnownedDataDirectory(t *testing.T) {
	for _, step := range []domain.OperationStep{
		domain.StepCreateContainer,
		domain.StepStartContainer,
	} {
		runtime := &fakeDockerRuntime{}
		volumes := &fakeVolumeValidator{err: fmt.Errorf(
			"%w: owner marker is missing", storage.ErrVolumeOwnership,
		)}
		executor := newDockerExecutor(
			t,
			fakeExecutionSpecs{spec: validExecutionSpec()},
			runtime,
		).WithVolumeValidator(volumes)
		err := executor.Execute(context.Background(), domain.ClaimedOperation{
			InstanceID: "ins-one",
			Step:       step,
		})
		var execErr *ExecutionError
		if !errors.As(err, &execErr) || execErr.Code != "VOLUME_OWNERSHIP" ||
			execErr.Retryable {
			t.Fatalf("%s: error = %#v", step, err)
		}
		if runtime.created != nil || runtime.started != nil {
			t.Fatalf("%s: Docker was called despite the refusal", step)
		}
		if len(volumes.specs) != 1 || volumes.specs[0].ProjectID != 20000 ||
			volumes.specs[0].DataPath != validExecutionSpec().DataPath {
			t.Fatalf("%s: validated %#v", step, volumes.specs)
		}
	}
}

func TestDockerStepExecutorProceedsWithAnOwnedDataDirectory(t *testing.T) {
	runtime := &fakeDockerRuntime{}
	executor := newDockerExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
	).WithVolumeValidator(&fakeVolumeValidator{})
	if err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepStartContainer,
	}); err != nil || runtime.started == nil {
		t.Fatalf("err=%v started=%v", err, runtime.started)
	}
}

func TestDockerStepExecutorRefreshesADBKeysInsideTheContainerAfterStart(t *testing.T) {
	// 2026-09-25: after a power loss every rebuild failed at create_container
	// (the Controller cannot write the Android-owned /data/misc/adb), and a
	// device-profile instance came back unauthorized to the provider adb server. The keys are now
	// written as root inside the started container.
	keys := []byte("ssh-rsa-probe probe@controller\nssh-rsa-provider adb@provider\n")
	runtime := &fakeDockerRuntime{execRes: docker.ExecResult{Output: "updated\n"}}
	executor := newDockerExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
	).WithADBKeys(keys)
	if err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepStartContainer,
	}); err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if runtime.started == nil || len(runtime.execs) != 1 {
		t.Fatalf("started=%v execs=%#v", runtime.started, runtime.execs)
	}
	exec := runtime.execs[0]
	if len(exec.Cmd) != 3 || exec.Cmd[0] != "/system/bin/sh" || exec.Cmd[1] != "-c" ||
		!strings.Contains(exec.Cmd[2], "/data/misc/adb") ||
		!strings.Contains(exec.Cmd[2], "ctl.restart adbd") {
		t.Fatalf("cmd = %#v", exec.Cmd)
	}
	want := "RC_ADB_KEYS=" + base64.StdEncoding.EncodeToString(keys)
	if len(exec.Env) != 1 || exec.Env[0] != want {
		t.Fatalf("env = %#v", exec.Env)
	}
}

func TestDockerStepExecutorFailsTheStartWhenTheKeyRefreshFails(t *testing.T) {
	runtime := &fakeDockerRuntime{execRes: docker.ExecResult{ExitCode: 1, Output: "base64: not found"}}
	executor := newDockerExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
	).WithADBKeys([]byte("key\n"))
	err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepStartContainer,
	})
	if err == nil || !strings.Contains(err.Error(), "base64: not found") {
		t.Fatalf("error = %v", err)
	}
}

func TestDockerStepExecutorStartsWithoutExecWhenNoKeysAreConfigured(t *testing.T) {
	runtime := &fakeDockerRuntime{}
	executor := newDockerExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
	)
	if err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepStartContainer,
	}); err != nil || len(runtime.execs) != 0 {
		t.Fatalf("err=%v execs=%#v", err, runtime.execs)
	}
}

func TestDockerStepExecutorWaitsForTheContainerShellBeforeRefreshingKeys(t *testing.T) {
	// LAN: the first exec after start hit first-stage init with no
	// /system/bin/sh yet, and the step failed DOCKER_REJECTED.
	notReady := docker.ExecResult{ExitCode: 127, Output: "exec /system/bin/sh: no such file or directory"}
	runtime := &fakeDockerRuntime{execQueue: []docker.ExecResult{
		notReady,
		notReady,
		{Output: "unchanged\n"},
	}}
	executor := newDockerExecutor(
		t,
		fakeExecutionSpecs{spec: validExecutionSpec()},
		runtime,
	).WithADBKeys([]byte("key\n"))
	slept := 0
	executor.sleep = func(context.Context, time.Duration) error {
		slept++
		return nil
	}
	if err := executor.Execute(context.Background(), domain.ClaimedOperation{
		InstanceID: "ins-one",
		Step:       domain.StepStartContainer,
	}); err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	if len(runtime.execs) != 3 || slept != 2 {
		t.Fatalf("execs=%d slept=%d", len(runtime.execs), slept)
	}
}
