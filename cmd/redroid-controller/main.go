package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/adb"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/adbregistry"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/api"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/application"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/config"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/dockerhub"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/imagebuild"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/inventory"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/observation"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/proxycheck"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/proxyrouter"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/publication"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/store"
)

var buildVersion = "dev"

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load()
	if err != nil {
		logger.Error("invalid configuration", "error", err)
		os.Exit(1)
	}

	db, err := store.Open(cfg.DatabasePath)
	if err != nil {
		logger.Error("open database", "error", err)
		os.Exit(1)
	}
	defer db.Close()

	if err := store.Migrate(context.Background(), db); err != nil {
		logger.Error("migrate database", "error", err)
		os.Exit(1)
	}

	runtime := docker.NewUnixClient(cfg.DockerSocket, cfg.DockerAPIVersion)
	inventoryService := inventory.NewService(runtime)
	repository := store.NewRepository(db)
	observationService := observation.NewService(
		inventoryService,
		repository,
		cfg.HistoryRetention,
	)
	handler := api.NewHandler(logger, db, observationService)
	var mutation *mutationRuntime
	if cfg.Mutation.Enabled {
		mutation, err = buildMutationRuntime(
			context.Background(),
			cfg.Mutation,
			logger,
			db,
			runtime,
			observationService,
		)
		if err != nil {
			logger.Error("initialize mutation runtime", "error", err)
			os.Exit(1)
		}
		handler = mutation.handler
	}

	server := &http.Server{
		Addr:              cfg.ListenAddress,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	signals, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go observationService.Run(signals, cfg.ReconcileInterval, logger)
	if mutation != nil {
		for _, loop := range mutation.loops {
			go loop(signals)
		}
	}

	errs := make(chan error, 1)
	go func() {
		logger.Info(
			"redroid controller listening",
			"address", cfg.ListenAddress,
			"observation_only", cfg.ObservationOnly,
			"mutation_enabled", cfg.Mutation.Enabled,
		)
		errs <- server.ListenAndServe()
	}()

	select {
	case <-signals.Done():
		logger.Info("shutdown requested")
	case err := <-errs:
		if !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server failed", "error", err)
			os.Exit(1)
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		logger.Error("http shutdown failed", "error", err)
		os.Exit(1)
	}
}

type backgroundLoop func(context.Context)

type mutationRuntime struct {
	handler http.Handler
	loops   []backgroundLoop
}

func buildMutationRuntime(
	ctx context.Context,
	cfg config.MutationConfig,
	logger *slog.Logger,
	db *sql.DB,
	dockerClient *docker.Client,
	observations *observation.Service,
) (*mutationRuntime, error) {
	if !cfg.PublicationEnabled {
		var publicationRequired int
		if err := db.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM instances
			WHERE publish = 1 AND observed_state != 'deleted'
		`).Scan(&publicationRequired); err != nil {
			return nil, fmt.Errorf("check instances that require publication: %w", err)
		}
		if publicationRequired != 0 {
			return nil, fmt.Errorf(
				"publication is disabled but %d active instances require it",
				publicationRequired,
			)
		}
	}
	preflight, err := storage.NewXFSPreflight(
		cfg.QuotaMount,
		cfg.DataRoot,
		cfg.QuarantineRoot,
		storage.FileMountInfoSource{},
		storage.ExecRunner{},
	)
	if err != nil {
		return nil, err
	}
	report, err := preflight.Check(ctx)
	if err != nil {
		return nil, err
	}
	logger.Info(
		"XFS mutation preflight passed",
		"mount", report.MountPath,
		"filesystem", report.Filesystem,
		"project_quota_option", report.ProjectQuotaOption,
		"mount_id", report.MountID,
	)
	repository := store.NewRepository(db)
	registryClient := dockerhub.NewClient("", &http.Client{Timeout: 15 * time.Second})
	var instanceADBKeys []byte
	if cfg.InstanceADBKeysFile != "" {
		instanceADBKeys, err = os.ReadFile(cfg.InstanceADBKeysFile)
		if err != nil {
			return nil, fmt.Errorf("read instance adb keys: %w", err)
		}
	}
	volumeManager, err := storage.NewVolumeManagerWithADBKeys(
		cfg.DataRoot,
		instanceADBKeys,
	)
	if err != nil {
		return nil, err
	}
	quarantineManager, err := storage.NewQuarantineManager(
		cfg.DataRoot,
		cfg.QuarantineRoot,
	)
	if err != nil {
		return nil, err
	}
	quota, err := storage.NewQuotaHelperClient(cfg.QuotaHelperSocket)
	if err != nil {
		return nil, err
	}
	proxyRouterClient, err := proxyrouter.NewClient(
		cfg.ProxyRouter.ExternalController,
		cfg.ProxyRouter.Secret,
		cfg.ProxyRouter.ReloadTimeout,
	)
	if err != nil {
		return nil, err
	}
	proxyRouterSyncer, err := proxyrouter.NewSyncer(
		repository,
		proxyRouterClient,
		proxyrouter.Settings{
			Network:            cfg.InstanceNetwork,
			RedirPort:          cfg.ProxyRouter.RedirPort,
			DNSPort:            cfg.ProxyRouter.DNSPort,
			FakeIPRange:        cfg.ProxyRouter.FakeIPRange,
			ExternalController: cfg.ProxyRouter.ExternalController,
			Secret:             cfg.ProxyRouter.Secret,
			Nameservers:        cfg.ProxyRouter.Nameservers,
		},
		cfg.ProxyRouter.ConfigPath,
	)
	if err != nil {
		return nil, err
	}
	dockerRuntime, err := docker.NewRuntime(
		dockerClient,
		docker.RuntimePolicy{
			DataRoot:      cfg.DataRoot,
			ADBPortMin:    cfg.ADBPortMin,
			ADBPortMax:    cfg.ADBPortMax,
			GPURenderNode: cfg.GPURenderNode,
			Network:       cfg.InstanceNetwork,
		},
	)
	if err != nil {
		return nil, err
	}
	dockerExecutor, err := application.NewDockerStepExecutor(
		repository,
		dockerRuntime,
		proxyRouterSyncer,
		cfg.DataRoot,
		cfg.InstanceNetwork,
		cfg.DockerStopTimeout,
	)
	if err != nil {
		return nil, err
	}
	dockerExecutor.WithVolumeValidator(volumeManager)
	dockerExecutor.WithADBKeys(volumeManager.AuthorizedADBKeys())
	storageExecutor, err := application.NewStorageStepExecutor(
		repository,
		volumeManager,
		quota,
		cfg.DataRoot,
	)
	if err != nil {
		return nil, err
	}
	probeClient, err := adb.NewClient(adb.Config{
		Executable: cfg.ADBExecutable,
		ServerHost: cfg.ProbeADBHost,
		ServerPort: cfg.ProbeADBPort,
		TargetHost: cfg.ProbeADBHost,
		PortMin:    cfg.ADBPortMin,
		PortMax:    cfg.ADBPortMax,
	}, adb.ExecRunner{})
	if err != nil {
		return nil, err
	}
	readiness, err := adb.NewReadiness(adb.ReadinessConfig{
		Timeout:              cfg.AndroidReadyTimeout,
		ProbeInterval:        cfg.AndroidProbeInterval,
		ConsecutiveSuccesses: cfg.AndroidReadySuccesses,
	}, probeClient)
	if err != nil {
		return nil, err
	}
	adbExecutor, err := application.NewADBStepExecutor(repository, readiness)
	if err != nil {
		return nil, err
	}
	quarantineExecutor, err := application.NewQuarantineStepExecutor(
		repository,
		repository,
		quarantineManager,
		application.QuarantineExecutorPolicy{
			DataRoot:        cfg.DataRoot,
			QuarantineRoot:  cfg.QuarantineRoot,
			ProjectIDMin:    cfg.ProjectIDMin,
			ProjectIDMax:    cfg.ProjectIDMax,
			ResetRetention:  cfg.ResetRetention,
			DeleteRetention: cfg.DeleteRetention,
		},
	)
	if err != nil {
		return nil, err
	}
	stateExecutor, err := application.NewStateStepExecutor(repository)
	if err != nil {
		return nil, err
	}
	registrations := []application.StepRegistration{
		{Step: domain.StepPrepareData, Executor: storageExecutor},
		{Step: domain.StepApplyQuota, Executor: storageExecutor},
		{Step: domain.StepCreateContainer, Executor: dockerExecutor},
		{Step: domain.StepStartContainer, Executor: dockerExecutor},
		{Step: domain.StepStopContainer, Executor: dockerExecutor},
		{Step: domain.StepRemoveContainer, Executor: dockerExecutor},
		{Step: domain.StepWaitAndroidReady, Executor: adbExecutor},
		{Step: domain.StepQuarantineData, Executor: quarantineExecutor},
		{Step: domain.StepRotateProjectID, Executor: quarantineExecutor},
		{Step: domain.StepReleaseAllocation, Executor: quarantineExecutor},
		{Step: domain.StepMarkAvailable, Executor: stateExecutor},
		{Step: domain.StepMarkDraining, Executor: stateExecutor},
		{Step: domain.StepMarkStopped, Executor: stateExecutor},
		{Step: domain.StepMarkDeleted, Executor: stateExecutor},
	}
	var attach *application.AttachReconciler
	if cfg.PublicationEnabled {
		providerClient, err := adb.NewClient(adb.Config{
			Executable: cfg.ADBExecutable,
			ServerHost: cfg.ProviderADBHost,
			ServerPort: cfg.ProviderADBPort,
			TargetHost: cfg.ProviderADBHost,
			PortMin:    cfg.ADBPortMin,
			PortMax:    cfg.ADBPortMax,
		}, adb.ExecRunner{})
		if err != nil {
			return nil, err
		}
		registry, err := adbregistry.New(providerClient)
		if err != nil {
			return nil, err
		}
		logger.Info(
			"publication enabled",
			"providerAdbHost", cfg.ProviderADBHost,
			"providerAdbPort", cfg.ProviderADBPort,
		)
		publisher, err := publication.NewPublisher(
			publication.PublisherConfig{
				ConvergenceTimeout: cfg.PublicationTimeout,
				PollInterval:       cfg.PublicationPollInterval,
			},
			providerClient,
			registry,
		)
		if err != nil {
			return nil, err
		}
		publicationExecutor, err := application.NewPublicationStepExecutor(
			repository,
			publisher,
			repository,
			cfg.ProviderADBHost,
		)
		if err != nil {
			return nil, err
		}
		registrations = append(
			registrations,
			application.StepRegistration{
				Step:     domain.StepPublishDevice,
				Executor: publicationExecutor,
			},
			application.StepRegistration{
				Step:     domain.StepUnpublishDevice,
				Executor: publicationExecutor,
			},
		)
		if cfg.AttachInterval > 0 {
			attach, err = application.NewAttachReconciler(
				repository,
				providerClient,
				logger,
			)
			if err != nil {
				return nil, err
			}
		}
	}
	dispatcher, err := application.NewStepDispatcher(registrations...)
	if err != nil {
		return nil, err
	}
	processID := fmt.Sprintf("controller-%d", os.Getpid())
	worker, err := application.NewWorker(
		application.WorkerConfig{
			ID:          processID + "-operations",
			Lease:       cfg.WorkerLease,
			StepTimeout: cfg.StepTimeout,
			BaseBackoff: cfg.BackoffBase,
			MaxBackoff:  cfg.BackoffMax,
		},
		repository,
		dispatcher,
	)
	if err != nil {
		return nil, err
	}
	cleanup, err := application.NewQuarantineCleanupService(
		application.QuarantineCleanupConfig{
			ID:          processID + "-cleanup",
			Lease:       cfg.CleanupLease,
			BaseBackoff: cfg.BackoffBase,
			MaxBackoff:  cfg.BackoffMax,
		},
		repository,
		quota,
		quota,
	)
	if err != nil {
		return nil, err
	}
	reaper, err := application.NewReaper(
		application.ReaperConfig{
			ID:          processID + "-reaper",
			Lease:       cfg.WorkerLease,
			BaseBackoff: cfg.BackoffBase,
			MaxBackoff:  cfg.BackoffMax,
		},
		repository,
		application.RandomIDGenerator{},
	)
	if err != nil {
		return nil, err
	}
	provisioner, err := application.NewProvisioner(
		repository,
		application.RandomIDGenerator{},
		domain.AllocationPolicy{
			ADBPortMin:   cfg.ADBPortMin,
			ADBPortMax:   cfg.ADBPortMax,
			ProjectIDMin: cfg.ProjectIDMin,
			ProjectIDMax: cfg.ProjectIDMax,
			DataRoot:     cfg.DataRoot,
			Capacity:     cfg.Capacity,
			Network:      cfg.InstanceNetwork,
		},
	)
	if err != nil {
		return nil, err
	}
	lifecycle, err := application.NewLifecycleService(
		repository,
		application.RandomIDGenerator{},
		cfg.Capacity,
	)
	if err != nil {
		return nil, err
	}
	reconfigurer, err := application.NewReconfigureService(
		repository,
		application.RandomIDGenerator{},
		cfg.Capacity,
	)
	if err != nil {
		return nil, err
	}
	reconciler, err := application.NewRuntimeReconciler(
		repository,
		observations,
		lifecycle,
	)
	if err != nil {
		return nil, err
	}
	imageBuilder, err := imagebuild.NewBuilder(cfg.ImageBuild, dockerClient)
	if err != nil {
		return nil, err
	}
	translation, err := imagebuild.NewTranslationDetector(dockerClient)
	if err != nil {
		return nil, err
	}
	handler, err := api.NewHandlerWithMutations(
		logger,
		db,
		observations,
		api.MutationDependencies{
			Config: api.MutationConfig{
				Token:              cfg.APIToken,
				PlatformSigningKey: cfg.PlatformSigningKey,
				DefaultTTL:         cfg.DefaultTTL,
				MaxTTL:             cfg.MaxTTL,
				ReclaimPolicy:      cfg.ReclaimPolicy,
				PublicationEnabled: cfg.PublicationEnabled,
				Version:            buildVersion,
				Capacity:           cfg.Capacity,
				ADBPortMin:         cfg.ADBPortMin,
				ADBPortMax:         cfg.ADBPortMax,
				ProjectIDMin:       cfg.ProjectIDMin,
				ProjectIDMax:       cfg.ProjectIDMax,
			},
			Provisioner:    provisioner,
			Lifecycle:      lifecycle,
			Reconfigurer:   reconfigurer,
			Repository:     repository,
			ImageDiscovery: dockerClient,
			ImagePuller:    dockerClient,
			ImageRemover:   dockerClient,
			ImageRegistry:  registryClient,
			AuditRecorder:  repository,
			ProxyChecker: proxycheck.NewChecker(
				cfg.ProxyRouter.CheckTarget,
				cfg.ProxyRouter.CheckTimeout,
			),
			ImageBuilder:     imageBuilder,
			Translation:      translation,
			AttachReconnects: attachReconnects(attach),
		},
	)
	if err != nil {
		return nil, err
	}
	loops := []backgroundLoop{
		func(ctx context.Context) {
			application.RunLoop(
				ctx,
				"operations",
				cfg.WorkerInterval,
				worker.RunOnce,
				logger,
			)
		},
		func(ctx context.Context) {
			application.RunLoop(
				ctx,
				"quarantine-cleanup",
				cfg.WorkerInterval,
				cleanup.RunOnce,
				logger,
			)
		},
		func(ctx context.Context) {
			application.RunLoop(
				ctx,
				"lease-reaper",
				cfg.WorkerInterval,
				reaper.RunOnce,
				logger,
			)
		},
		func(ctx context.Context) {
			application.RunLoop(
				ctx,
				"runtime-reconcile",
				cfg.WorkerInterval,
				reconciler.RunOnce,
				logger,
			)
		},
		func(ctx context.Context) {
			// Rendering is deterministic, so a tick with nothing to do
			// writes nothing and reloads nothing. Running it on the loop is
			// what repairs a config edited by hand or left behind by a
			// Controller that died mid-operation.
			application.RunLoop(
				ctx,
				"proxy-router-sync",
				cfg.WorkerInterval,
				proxyRouterSyncer.Sync,
				logger,
			)
		},
	}
	if attach != nil {
		loops = append(loops, func(ctx context.Context) {
			application.RunLoop(
				ctx,
				"adb-attach",
				cfg.AttachInterval,
				attach.RunOnce,
				logger,
			)
		})
	}
	return &mutationRuntime{handler: handler, loops: loops}, nil
}

// attachReconnects exposes the reconciler's counter to /metrics, or nothing
// when the reconciler does not run.
func attachReconnects(attach *application.AttachReconciler) func() uint64 {
	if attach == nil {
		return nil
	}
	return attach.Reconnects
}
