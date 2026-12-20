package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/adb"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/application"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/publication"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type acceptanceDocker struct {
	created bool
	started bool
	stopped bool
	removed bool
	spec    docker.ContainerSpec
}

func (runtime *acceptanceDocker) CreateContainer(
	_ context.Context,
	spec docker.ContainerSpec,
) (docker.CreateResult, error) {
	runtime.created = true
	runtime.spec = spec
	return docker.CreateResult{ContainerID: "container-one", Created: true}, nil
}

func (runtime *acceptanceDocker) ExecInContainer(
	context.Context,
	docker.OwnedContainerRef,
	docker.ExecSpec,
) (docker.ExecResult, error) {
	return docker.ExecResult{}, nil
}

func (runtime *acceptanceDocker) StartContainer(
	context.Context,
	docker.OwnedContainerRef,
) error {
	runtime.started = true
	return nil
}

func (runtime *acceptanceDocker) StopContainer(
	context.Context,
	docker.OwnedContainerRef,
	time.Duration,
) error {
	runtime.stopped = true
	return nil
}

func (runtime *acceptanceDocker) RemoveContainer(
	context.Context,
	docker.OwnedContainerRef,
) error {
	runtime.removed = true
	return nil
}

type acceptanceQuota struct {
	applied bool
	spec    storage.QuotaSpec
}

func (quota *acceptanceQuota) Apply(
	_ context.Context,
	spec storage.QuotaSpec,
) error {
	quota.applied = true
	quota.spec = spec
	return nil
}

type acceptanceReady struct{}

func (acceptanceReady) WaitReady(
	context.Context,
	int,
) (adb.ReadySnapshot, error) {
	return adb.ReadySnapshot{
		State:               "device",
		BootCompleted:       true,
		PackageManagerReady: true,
	}, nil
}

type acceptancePublication struct {
	published   bool
	unpublished bool
}

func (runtime *acceptancePublication) Publish(
	context.Context,
	int,
	string,
) (publication.DeviceStatus, error) {
	runtime.published = true
	return publication.DeviceStatus{Present: true, Ready: true}, nil
}

func (runtime *acceptancePublication) Unpublish(
	context.Context,
	int,
	string,
) (publication.DeviceStatus, error) {
	runtime.unpublished = true
	return publication.DeviceStatus{}, nil
}

func acceptanceDataRoot(t *testing.T) string {
	t.Helper()
	tempRoot, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("EvalSymlinks(temp root) error = %v", err)
	}
	root := filepath.Join(tempRoot, "instances")
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	return root
}

func acceptanceInstance(
	t *testing.T,
	repository *Repository,
	root string,
) domain.Reservation {
	t.Helper()
	now := time.Now().UTC()
	reservation, err := repository.ReserveCreate(
		context.Background(),
		domain.ReservationInput{
			IdempotencyKey: "acceptance-create",
			RequestHash:    "acceptancehash",
			InstanceID:     "ins-acceptance",
			OperationID:    "op-acceptance-create",
			LogicalSerial:  "rd-acceptance",
			Spec: domain.CreateSpec{
				ImageID:           "android-14",
				ResourceProfileID: "standard",
				ProxyProfileID:    "none",
				Publish:           true,
			},
			Policy: domain.AllocationPolicy{
				ADBPortMin:   56000,
				ADBPortMax:   56009,
				ProjectIDMin: 20000,
				ProjectIDMax: 20009,
				DataRoot:     root,
				Network: domain.InstanceNetworkPolicy{
					Name:    "redroid-net",
					Subnet:  "172.20.0.0/16",
					Gateway: "172.20.0.1",
					HostMin: 2,
					HostMax: 254,
				},
			},
			CreatedAt: now,
		},
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if err := repository.CreateLease(
		context.Background(),
		domain.LeaseInput{
			InstanceID:    reservation.InstanceID,
			ExpiresAt:     now.Add(2 * time.Hour),
			MaxExpiresAt:  now.Add(24 * time.Hour),
			ReclaimPolicy: domain.ReclaimResetThenStop,
			CreatedAt:     now,
		},
	); err != nil {
		t.Fatalf("CreateLease() error = %v", err)
	}
	return reservation
}

func TestOfflineIntegratedCreateAndStopLifecycle(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	root := acceptanceDataRoot(t)
	reservation := acceptanceInstance(t, repository, root)
	worker, dockerRuntime, quota, publication := acceptanceWorker(
		t,
		repository,
		root,
	)
	runUntilIdle(t, worker)
	instance, err := repository.GetInstance(
		context.Background(),
		reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("GetInstance() error = %v", err)
	}
	if instance.ObservedState != domain.StateAvailable ||
		!dockerRuntime.created ||
		!dockerRuntime.started ||
		!quota.applied ||
		!publication.published ||
		instance.PublicationState != domain.PublicationPublished {
		t.Fatalf(
			"instance=%#v docker=%#v quota=%#v",
			instance,
			dockerRuntime,
			quota,
		)
	}
	if _, err := repository.ScheduleOperation(
		context.Background(),
		domain.OperationInput{
			ID:             "op-acceptance-stop",
			InstanceID:     reservation.InstanceID,
			IdempotencyKey: "acceptance-stop",
			RequestHash:    "acceptancestophash",
			Type:           domain.OperationStop,
			CreatedAt:      time.Now().UTC(),
		},
	); err != nil {
		t.Fatalf("ScheduleOperation(stop) error = %v", err)
	}
	runUntilIdle(t, worker)
	instance, err = repository.GetInstance(context.Background(), reservation.InstanceID)
	if err != nil {
		t.Fatalf("GetInstance(after stop) error = %v", err)
	}
	if instance.ObservedState != domain.StateStopped ||
		!dockerRuntime.stopped ||
		!publication.unpublished ||
		instance.PublicationState != domain.PublicationUnpublished {
		t.Fatalf("instance=%#v docker=%#v", instance, dockerRuntime)
	}
}

// acceptanceWorker wires the real repository and step executors to fake
// external adapters, so a plan runs step by step exactly as it would in
// production without touching Docker, XFS or the provider adb server.
func acceptanceWorker(
	t *testing.T,
	repository *Repository,
	root string,
) (*application.Worker, *acceptanceDocker, *acceptanceQuota, *acceptancePublication) {
	volumes, err := storage.NewVolumeManager(root)
	if err != nil {
		t.Fatalf("NewVolumeManager() error = %v", err)
	}
	dockerRuntime := &acceptanceDocker{}
	quota := &acceptanceQuota{}
	dockerExecutor, err := application.NewDockerStepExecutor(
		repository,
		dockerRuntime,
		acceptanceEgress{},
		root,
		domain.InstanceNetworkPolicy{
			Name:    "redroid-net",
			Subnet:  "172.20.0.0/16",
			Gateway: "172.20.0.1",
			HostMin: 2,
			HostMax: 254,
		},
		time.Second,
	)
	if err != nil {
		t.Fatalf("NewDockerStepExecutor() error = %v", err)
	}
	storageExecutor, err := application.NewStorageStepExecutor(
		repository,
		volumes,
		quota,
		root,
	)
	if err != nil {
		t.Fatalf("NewStorageStepExecutor() error = %v", err)
	}
	adbExecutor, err := application.NewADBStepExecutor(
		repository,
		acceptanceReady{},
	)
	if err != nil {
		t.Fatalf("NewADBStepExecutor() error = %v", err)
	}
	stateExecutor, err := application.NewStateStepExecutor(repository)
	if err != nil {
		t.Fatalf("NewStateStepExecutor() error = %v", err)
	}
	publication := &acceptancePublication{}
	publicationExecutor, err := application.NewPublicationStepExecutor(
		repository,
		publication,
		repository,
		"127.0.0.1",
	)
	if err != nil {
		t.Fatalf("NewPublicationStepExecutor() error = %v", err)
	}
	dispatcher, err := application.NewStepDispatcher(
		application.StepRegistration{
			Step: domain.StepPrepareData, Executor: storageExecutor,
		},
		application.StepRegistration{
			Step: domain.StepApplyQuota, Executor: storageExecutor,
		},
		application.StepRegistration{
			Step: domain.StepCreateContainer, Executor: dockerExecutor,
		},
		application.StepRegistration{
			Step: domain.StepStartContainer, Executor: dockerExecutor,
		},
		application.StepRegistration{
			Step: domain.StepStopContainer, Executor: dockerExecutor,
		},
		application.StepRegistration{
			Step: domain.StepRemoveContainer, Executor: dockerExecutor,
		},
		application.StepRegistration{
			Step: domain.StepWaitAndroidReady, Executor: adbExecutor,
		},
		application.StepRegistration{
			Step: domain.StepPublishDevice, Executor: publicationExecutor,
		},
		application.StepRegistration{
			Step: domain.StepUnpublishDevice, Executor: publicationExecutor,
		},
		application.StepRegistration{
			Step: domain.StepMarkAvailable, Executor: stateExecutor,
		},
		application.StepRegistration{
			Step: domain.StepMarkDraining, Executor: stateExecutor,
		},
		application.StepRegistration{
			Step: domain.StepMarkStopped, Executor: stateExecutor,
		},
	)
	if err != nil {
		t.Fatalf("NewStepDispatcher() error = %v", err)
	}
	worker, err := application.NewWorker(
		application.WorkerConfig{
			ID:          "acceptance-worker",
			Lease:       time.Minute,
			StepTimeout: 30 * time.Second,
			BaseBackoff: time.Millisecond,
			MaxBackoff:  time.Second,
		},
		repository,
		dispatcher,
	)
	if err != nil {
		t.Fatalf("NewWorker() error = %v", err)
	}
	return worker, dockerRuntime, quota, publication
}

func runUntilIdle(t *testing.T, worker *application.Worker) {
	t.Helper()
	for iteration := 0; iteration < 32; iteration++ {
		worked, err := worker.RunOnce(context.Background())
		if err != nil {
			t.Fatalf("RunOnce(%d) error = %v", iteration, err)
		}
		if !worked {
			return
		}
	}
	t.Fatal("worker did not become idle")
}

// TestOfflineIntegratedReconfigureAppliesNewHardware drives a configuration
// change through the same worker loop production uses, and asserts that the
// container Docker is asked to create carries the requested values.
func TestOfflineIntegratedReconfigureAppliesNewHardware(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	root := acceptanceDataRoot(t)
	reservation := acceptanceInstance(t, repository, root)
	worker, dockerRuntime, quota, publication := acceptanceWorker(
		t,
		repository,
		root,
	)
	runUntilIdle(t, worker)
	if dockerRuntime.spec.MemoryBytes != 2147483648 ||
		dockerRuntime.spec.Boot.DPI != 420 {
		t.Fatalf("created container spec = %#v", dockerRuntime.spec)
	}

	memory := int64(6 << 30)
	result, err := repository.ReconfigureInstance(
		context.Background(),
		domain.ReconfigureInput{
			InstanceID:     reservation.InstanceID,
			IdempotencyKey: "acceptance-reconfigure",
			RequestHash:    "acceptancereconfigurehash",
			OperationID:    "op-acceptance-reconfigure",
			Patch: domain.InstanceConfigurationPatch{
				MemoryBytes: &memory,
				DiskBytes:   int64Pointer(20 << 30),
				Boot: &domain.BootProfile{
					Width:   1440,
					Height:  3200,
					DPI:     560,
					FPS:     60,
					GPUMode: "guest",
				},
			},
			RequestedAt: time.Now().UTC(),
		},
	)
	if err != nil {
		t.Fatalf("ReconfigureInstance() error = %v", err)
	}
	if result.Operation == nil {
		t.Fatal("operation = nil, want a queued reconfigure operation")
	}
	dockerRuntime.removed = false
	publication.unpublished = false
	quota.applied = false
	runUntilIdle(t, worker)

	operation, err := repository.GetOperation(
		context.Background(),
		result.Operation.OperationID,
	)
	if err != nil {
		t.Fatalf("GetOperation() error = %v", err)
	}
	if operation.Status != domain.OperationSucceeded {
		t.Fatalf("operation = %#v", operation)
	}
	// The container has to be rebuilt with the new values, the quota reapplied
	// with the larger disk, and the device republished afterwards.
	if !dockerRuntime.removed ||
		dockerRuntime.spec.MemoryBytes != memory ||
		dockerRuntime.spec.MemorySwapBytes != memory ||
		dockerRuntime.spec.Boot.Width != 1440 ||
		dockerRuntime.spec.Boot.DPI != 560 {
		t.Fatalf("rebuilt container spec = %#v", dockerRuntime.spec)
	}
	if !quota.applied || quota.spec.BlockHardBytes != 20<<30 {
		t.Fatalf("quota = %#v", quota)
	}
	if !publication.unpublished || !publication.published {
		t.Fatalf("publication = %#v", publication)
	}
	instance, err := repository.GetInstance(
		context.Background(),
		reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("GetInstance() error = %v", err)
	}
	if instance.ObservedState != domain.StateAvailable ||
		instance.DesiredState != domain.DesiredRunning ||
		instance.PublicationState != domain.PublicationPublished ||
		instance.MemoryBytes != memory ||
		!instance.HardwareCustomized {
		t.Fatalf("instance = %#v", instance)
	}
}

// TestOfflineIntegratedReconfigureLeavesAStoppedInstanceStopped guards the rule
// that a configuration change never decides whether an instance should run.
func TestOfflineIntegratedReconfigureLeavesAStoppedInstanceStopped(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	root := acceptanceDataRoot(t)
	reservation := acceptanceInstance(t, repository, root)
	worker, dockerRuntime, _, _ := acceptanceWorker(t, repository, root)
	runUntilIdle(t, worker)
	if _, err := repository.ScheduleOperation(
		context.Background(),
		domain.OperationInput{
			ID:             "op-acceptance-stop",
			InstanceID:     reservation.InstanceID,
			IdempotencyKey: "acceptance-stop",
			RequestHash:    "acceptancestophash",
			Type:           domain.OperationStop,
			CreatedAt:      time.Now().UTC(),
		},
	); err != nil {
		t.Fatalf("ScheduleOperation(stop) error = %v", err)
	}
	runUntilIdle(t, worker)

	dockerRuntime.started = false
	if _, err := repository.ReconfigureInstance(
		context.Background(),
		domain.ReconfigureInput{
			InstanceID:     reservation.InstanceID,
			IdempotencyKey: "acceptance-reconfigure-stopped",
			RequestHash:    "acceptancereconfigurestoppedhash",
			OperationID:    "op-acceptance-reconfigure-stopped",
			Patch: domain.InstanceConfigurationPatch{
				CPUMillicores: int64Pointer(4000),
			},
			RequestedAt: time.Now().UTC(),
		},
	); err != nil {
		t.Fatalf("ReconfigureInstance() error = %v", err)
	}
	runUntilIdle(t, worker)

	instance, err := repository.GetInstance(
		context.Background(),
		reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("GetInstance() error = %v", err)
	}
	if instance.ObservedState != domain.StateStopped ||
		instance.DesiredState != domain.DesiredStopped ||
		instance.CPUMillicores != 4000 {
		t.Fatalf("instance = %#v", instance)
	}
	if dockerRuntime.started {
		t.Fatal("a stopped instance was started by a configuration change")
	}
	if dockerRuntime.spec.CPUMillicores != 4000 {
		t.Fatalf("recreated container spec = %#v", dockerRuntime.spec)
	}
}

// acceptanceEgress stands in for the host proxy router: the acceptance run has
// no router to talk to, and the router contract is covered by its own tests.
type acceptanceEgress struct{}

func (acceptanceEgress) Sync(context.Context) (bool, error) { return false, nil }
