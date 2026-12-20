package application

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync/atomic"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// AttachTargetLister lists the instances that must stay connected to the
// provider adb server.
type AttachTargetLister interface {
	ListAttachTargets(context.Context) ([]domain.AttachTarget, error)
}

// AttachTransport is the provider adb server (5038): what it currently lists
// and how to connect an instance's loopback ADB port to it.
type AttachTransport interface {
	Devices(context.Context) (map[string]string, error)
	Connect(context.Context, int) (string, error)
	Endpoint(int) (string, error)
}

// AttachReconciler reconnects published instances that dropped off the
// provider adb server, which happens whenever that server restarts. It
// replaces the old host sync script, whose label filter never matched a
// Controller-managed container.
type AttachReconciler struct {
	targets    AttachTargetLister
	transport  AttachTransport
	logger     *slog.Logger
	reconnects atomic.Uint64
}

func NewAttachReconciler(
	targets AttachTargetLister,
	transport AttachTransport,
	logger *slog.Logger,
) (*AttachReconciler, error) {
	if targets == nil || transport == nil || logger == nil {
		return nil, errors.New("attach reconciler dependencies are required")
	}
	return &AttachReconciler{
		targets:   targets,
		transport: transport,
		logger:    logger,
	}, nil
}

// Reconnects is the number of successful reconnects since start, exported as
// redroid_controller_adb_attach_reconnects_total.
func (reconciler *AttachReconciler) Reconnects() uint64 {
	return reconciler.reconnects.Load()
}

// RunOnce connects every target that is absent from the provider server or
// listed as offline. A target in any other state (device, unauthorized, …) is
// left alone: reconnecting would not change it. It never asks for an
// immediate rerun.
func (reconciler *AttachReconciler) RunOnce(ctx context.Context) (bool, error) {
	targets, err := reconciler.targets.ListAttachTargets(ctx)
	if err != nil {
		return false, err
	}
	if len(targets) == 0 {
		return false, nil
	}
	devices, err := reconciler.transport.Devices(ctx)
	if err != nil {
		return false, fmt.Errorf("list provider adb devices: %w", err)
	}
	var failures []error
	for _, target := range targets {
		endpoint, err := reconciler.transport.Endpoint(target.ADBPort)
		if err != nil {
			failures = append(failures, fmt.Errorf("instance %s: %w", target.InstanceID, err))
			continue
		}
		state, listed := devices[endpoint]
		if listed && state != "offline" {
			continue
		}
		if _, err := reconciler.transport.Connect(ctx, target.ADBPort); err != nil {
			failures = append(failures, fmt.Errorf("reconnect instance %s: %w", target.InstanceID, err))
			continue
		}
		reconciler.reconnects.Add(1)
		previous := "absent"
		if listed {
			previous = state
		}
		reconciler.logger.Info(
			"reconnected instance to the provider adb server",
			"instanceId", target.InstanceID,
			"endpoint", endpoint,
			"previousState", previous,
		)
	}
	return false, errors.Join(failures...)
}
