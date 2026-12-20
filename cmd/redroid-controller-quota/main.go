package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/storage"
)

type helperConfig struct {
	SocketPath     string
	SocketGroup    string
	DataRoot       string
	QuarantineRoot string
	QuotaMount     string
	ProjectIDMin   int
	ProjectIDMax   int
}

type loggingQuota struct {
	logger     *slog.Logger
	quota      storage.PrivilegedQuotaRuntime
	quarantine storage.PrivilegedQuarantineRuntime
}

func (runtime loggingQuota) Apply(
	ctx context.Context,
	spec storage.QuotaSpec,
) error {
	err := runtime.quota.Apply(ctx, spec)
	if err != nil {
		runtime.logger.Error(
			"apply project quota failed",
			"instance_id", spec.InstanceID,
			"project_id", spec.ProjectID,
			"error", err,
		)
	}
	return err
}

func (runtime loggingQuota) Release(ctx context.Context, projectID int) error {
	err := runtime.quota.Release(ctx, projectID)
	if err != nil {
		runtime.logger.Error(
			"release project quota failed",
			"project_id", projectID,
			"error", err,
		)
	}
	return err
}

func (runtime loggingQuota) Cleanup(spec storage.QuarantineSpec) error {
	err := runtime.quarantine.Cleanup(spec)
	if err != nil {
		runtime.logger.Error(
			"cleanup quarantine failed",
			"instance_id", spec.InstanceID,
			"operation_id", spec.OperationID,
			"project_id", spec.ProjectID,
			"error", err,
		)
	}
	return err
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	cfg, err := loadHelperConfig()
	if err != nil {
		logger.Error("invalid quota helper configuration", "error", err)
		os.Exit(1)
	}
	quota, err := storage.NewXFSQuota(
		cfg.DataRoot,
		cfg.QuotaMount,
		storage.ExecRunner{},
	)
	if err != nil {
		logger.Error("initialize XFS quota runtime", "error", err)
		os.Exit(1)
	}
	quarantine, err := storage.NewQuarantineManager(
		cfg.DataRoot,
		cfg.QuarantineRoot,
	)
	if err != nil {
		logger.Error("initialize quarantine cleanup runtime", "error", err)
		os.Exit(1)
	}
	runtime := loggingQuota{
		logger:     logger,
		quota:      quota,
		quarantine: quarantine,
	}
	// No guest-disk routes: the loop image was mounted in this unit's private
	// mount namespace (ProtectSystem=strict), so containers never saw it and
	// the per-instance disk never took effect. Size is enforced by the XFS
	// project quota alone (decided 2026-09-25).
	handler, err := storage.NewQuotaHelperHandlerWithCleanup(
		cfg.DataRoot,
		cfg.QuarantineRoot,
		cfg.ProjectIDMin,
		cfg.ProjectIDMax,
		runtime,
		runtime,
	)
	if err != nil {
		logger.Error("initialize quota helper handler", "error", err)
		os.Exit(1)
	}
	listener, err := listenUnix(cfg.SocketPath, cfg.SocketGroup)
	if err != nil {
		logger.Error("listen on quota helper socket", "error", err)
		os.Exit(1)
	}
	defer func() {
		_ = listener.Close()
		_ = os.Remove(cfg.SocketPath)
	}()

	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 2 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	signals, stop := signal.NotifyContext(
		context.Background(),
		syscall.SIGINT,
		syscall.SIGTERM,
	)
	defer stop()
	errs := make(chan error, 1)
	go func() {
		logger.Info(
			"quota helper listening",
			"socket", cfg.SocketPath,
			"project_id_min", cfg.ProjectIDMin,
			"project_id_max", cfg.ProjectIDMax,
		)
		errs <- server.Serve(listener)
	}()
	select {
	case <-signals.Done():
		logger.Info("quota helper shutdown requested")
	case err := <-errs:
		if !errors.Is(err, http.ErrServerClosed) {
			logger.Error("quota helper failed", "error", err)
			os.Exit(1)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		logger.Error("quota helper shutdown failed", "error", err)
		os.Exit(1)
	}
}

func loadHelperConfig() (helperConfig, error) {
	if os.Getenv("REDROID_QUOTA_HELPER_CONFIRM") !=
		"I_UNDERSTAND_THIS_SERVICE_MODIFIES_XFS_QUOTAS" {
		return helperConfig{}, errors.New("quota helper confirmation is required")
	}
	cfg := helperConfig{
		SocketPath:  os.Getenv("REDROID_QUOTA_HELPER_SOCKET"),
		SocketGroup: os.Getenv("REDROID_QUOTA_HELPER_SOCKET_GROUP"),
		DataRoot:    os.Getenv("REDROID_QUOTA_HELPER_DATA_ROOT"),
		QuarantineRoot: os.Getenv(
			"REDROID_QUOTA_HELPER_QUARANTINE_ROOT",
		),
		QuotaMount: os.Getenv("REDROID_QUOTA_HELPER_MOUNT"),
	}
	var err error
	cfg.ProjectIDMin, err = positiveIntEnv("REDROID_QUOTA_HELPER_PROJECT_ID_MIN")
	if err != nil {
		return helperConfig{}, err
	}
	cfg.ProjectIDMax, err = positiveIntEnv("REDROID_QUOTA_HELPER_PROJECT_ID_MAX")
	if err != nil {
		return helperConfig{}, err
	}
	cleanSocket := filepath.Clean(cfg.SocketPath)
	if !filepath.IsAbs(cleanSocket) ||
		cleanSocket == string(filepath.Separator) ||
		strings.TrimSpace(cfg.SocketGroup) == "" ||
		cfg.ProjectIDMin > cfg.ProjectIDMax {
		return helperConfig{}, errors.New("quota helper policy is invalid")
	}
	cfg.SocketPath = cleanSocket
	return cfg, nil
}

func positiveIntEnv(name string) (int, error) {
	value := os.Getenv(name)
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("%s must be a positive integer", name)
	}
	return parsed, nil
}

func listenUnix(path, groupName string) (net.Listener, error) {
	parent := filepath.Dir(path)
	info, err := os.Lstat(parent)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("socket parent is not a real directory")
	}
	resolved, err := filepath.EvalSymlinks(parent)
	if err != nil || resolved != parent {
		return nil, errors.New("socket parent contains a symbolic link")
	}
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return nil, errors.New("refusing to replace non-socket path")
		}
		if err := os.Remove(path); err != nil {
			return nil, fmt.Errorf("remove stale socket: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return nil, fmt.Errorf("inspect socket: %w", err)
	}
	group, err := user.LookupGroup(groupName)
	if err != nil {
		return nil, fmt.Errorf("lookup socket group: %w", err)
	}
	gid, err := strconv.Atoi(group.Gid)
	if err != nil {
		return nil, fmt.Errorf("parse socket group ID: %w", err)
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chown(path, 0, gid); err != nil {
		_ = listener.Close()
		_ = os.Remove(path)
		return nil, fmt.Errorf("set socket ownership: %w", err)
	}
	if err := os.Chmod(path, 0o660); err != nil {
		_ = listener.Close()
		_ = os.Remove(path)
		return nil, fmt.Errorf("set socket mode: %w", err)
	}
	return listener, nil
}
