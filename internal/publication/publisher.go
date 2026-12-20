// Package publication moves an instance onto the provider adb server (5038)
// and waits until the registry reports it present and ready, or gone again.
// The device data plane is ADB only (ADR-021); the registry answers from that
// same adb server (internal/adbregistry).
package publication

import (
	"context"
	"errors"
	"fmt"
	"time"
)

var (
	ErrInvalidConfig = errors.New("invalid publication configuration")
	ErrNotConverged  = errors.New("publication did not converge")
)

// DeviceStatus is what the registry knows about one provider serial.
type DeviceStatus struct {
	Serial  string
	Present bool
	Ready   bool
}

// Registry answers whether a provider serial is present and ready.
type Registry interface {
	Device(context.Context, string) (DeviceStatus, error)
}

// ProviderTransport connects an instance's ADB port to the provider adb
// server and disconnects it again.
type ProviderTransport interface {
	Connect(context.Context, int) (string, error)
	Disconnect(context.Context, int) error
}

type PublisherConfig struct {
	ConvergenceTimeout time.Duration
	PollInterval       time.Duration
}

type Publisher struct {
	transport ProviderTransport
	registry  Registry
	timeout   time.Duration
	interval  time.Duration
	wait      func(context.Context, time.Duration) error
}

func NewPublisher(
	config PublisherConfig,
	transport ProviderTransport,
	registry Registry,
) (*Publisher, error) {
	if transport == nil ||
		registry == nil ||
		config.ConvergenceTimeout <= 0 ||
		config.PollInterval <= 0 ||
		config.PollInterval >= config.ConvergenceTimeout {
		return nil, ErrInvalidConfig
	}
	return &Publisher{
		transport: transport,
		registry:  registry,
		timeout:   config.ConvergenceTimeout,
		interval:  config.PollInterval,
		wait:      waitContext,
	}, nil
}

func (publisher *Publisher) Publish(
	ctx context.Context,
	adbPort int,
	serial string,
) (DeviceStatus, error) {
	endpoint, err := publisher.transport.Connect(ctx, adbPort)
	if err != nil {
		return DeviceStatus{}, err
	}
	if endpoint != serial {
		return DeviceStatus{}, fmt.Errorf(
			"%w: provider endpoint %q does not match serial %q",
			ErrInvalidConfig,
			endpoint,
			serial,
		)
	}
	return publisher.waitFor(ctx, serial, func(status DeviceStatus) bool {
		return status.Present && status.Ready
	})
}

func (publisher *Publisher) Unpublish(
	ctx context.Context,
	adbPort int,
	serial string,
) (DeviceStatus, error) {
	if err := publisher.transport.Disconnect(ctx, adbPort); err != nil {
		return DeviceStatus{}, err
	}
	return publisher.waitFor(ctx, serial, func(status DeviceStatus) bool {
		return !status.Present
	})
}

func (publisher *Publisher) waitFor(
	ctx context.Context,
	serial string,
	ready func(DeviceStatus) bool,
) (DeviceStatus, error) {
	waitContext, cancel := context.WithTimeout(ctx, publisher.timeout)
	defer cancel()
	var last DeviceStatus
	var lastErr error
	for {
		status, err := publisher.registry.Device(waitContext, serial)
		if err == nil {
			last = status
			if ready(status) {
				return status, nil
			}
		} else {
			lastErr = err
		}
		if err := publisher.wait(waitContext, publisher.interval); err != nil {
			if errors.Is(waitContext.Err(), context.DeadlineExceeded) {
				return last, fmt.Errorf(
					"%w: timeout after %s: %v",
					ErrNotConverged,
					publisher.timeout,
					lastErr,
				)
			}
			return last, waitContext.Err()
		}
	}
}

func waitContext(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
