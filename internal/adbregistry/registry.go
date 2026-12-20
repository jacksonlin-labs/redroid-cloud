// Package adbregistry answers the publisher's question "is this serial
// present and ready" from the provider adb server (5038) itself (ADR-021 §七).
package adbregistry

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/publication"
)

var (
	ErrInvalidConfig = errors.New("invalid ADB registry configuration")
	ErrInvalidSerial = errors.New("invalid ADB registry serial")
)

// Transport is the provider adb server: what it lists, a shell on one of its
// devices, and the canonical serial of an instance's ADB port.
type Transport interface {
	Devices(context.Context) (map[string]string, error)
	Shell(context.Context, int, ...string) (string, error)
	Endpoint(int) (string, error)
}

// Registry implements publication.Registry on top of the provider adb server.
// A listed device is present; it is ready once its state is "device" and
// sys.boot_completed reads 1. Nothing on 5038 says who is using a device;
// renewal of a lease in use is the platform's job (D11).
type Registry struct {
	transport Transport
}

var _ publication.Registry = (*Registry)(nil)

func New(transport Transport) (*Registry, error) {
	if transport == nil {
		return nil, ErrInvalidConfig
	}
	return &Registry{transport: transport}, nil
}

func (registry *Registry) Device(
	ctx context.Context,
	serial string,
) (publication.DeviceStatus, error) {
	port, err := registry.port(serial)
	if err != nil {
		return publication.DeviceStatus{}, err
	}
	devices, err := registry.transport.Devices(ctx)
	if err != nil {
		return publication.DeviceStatus{}, fmt.Errorf("list provider adb devices: %w", err)
	}
	state, listed := devices[serial]
	if !listed {
		return publication.DeviceStatus{Serial: serial}, nil
	}
	status := publication.DeviceStatus{Serial: serial, Present: true}
	if state != "device" {
		return status, nil
	}
	boot, err := registry.transport.Shell(ctx, port, "getprop", "sys.boot_completed")
	if err != nil {
		return publication.DeviceStatus{}, fmt.Errorf("read boot state of %s: %w", serial, err)
	}
	status.Ready = boot == "1"
	return status, nil
}

// port accepts only the canonical endpoint the transport itself would build
// for a port in the pool, so nothing else ever reaches an adb command line.
func (registry *Registry) port(serial string) (int, error) {
	_, rawPort, err := net.SplitHostPort(serial)
	if err != nil {
		return 0, fmt.Errorf("%w: %q", ErrInvalidSerial, serial)
	}
	port, err := strconv.Atoi(rawPort)
	if err != nil {
		return 0, fmt.Errorf("%w: %q", ErrInvalidSerial, serial)
	}
	endpoint, err := registry.transport.Endpoint(port)
	if err != nil {
		return 0, fmt.Errorf("%w: %q: %v", ErrInvalidSerial, serial, err)
	}
	if endpoint != serial {
		return 0, fmt.Errorf("%w: %q", ErrInvalidSerial, serial)
	}
	return port, nil
}
