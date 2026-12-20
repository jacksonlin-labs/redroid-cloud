package application

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"strings"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type fixedAttachTargets struct {
	targets []domain.AttachTarget
	err     error
}

func (lister fixedAttachTargets) ListAttachTargets(context.Context) ([]domain.AttachTarget, error) {
	return lister.targets, lister.err
}

// recordingTransport stands in for the provider adb server and records every
// connect.
type recordingTransport struct {
	devices    map[string]string
	devicesErr error
	connectErr map[int]error
	connects   []int
}

func (transport *recordingTransport) Devices(context.Context) (map[string]string, error) {
	return transport.devices, transport.devicesErr
}

func (transport *recordingTransport) Connect(_ context.Context, port int) (string, error) {
	transport.connects = append(transport.connects, port)
	if err := transport.connectErr[port]; err != nil {
		return "", err
	}
	return fmt.Sprintf("127.0.0.1:%d", port), nil
}

func (transport *recordingTransport) Endpoint(port int) (string, error) {
	if port < 56000 || port > 56099 {
		return "", errors.New("ADB port is outside the configured pool")
	}
	return fmt.Sprintf("127.0.0.1:%d", port), nil
}

func newAttachReconciler(
	t *testing.T,
	targets []domain.AttachTarget,
	transport *recordingTransport,
) (*AttachReconciler, *bytes.Buffer) {
	t.Helper()
	var logs bytes.Buffer
	reconciler, err := NewAttachReconciler(
		fixedAttachTargets{targets: targets},
		transport,
		slog.New(slog.NewTextHandler(&logs, nil)),
	)
	if err != nil {
		t.Fatalf("NewAttachReconciler() error = %v", err)
	}
	return reconciler, &logs
}

func TestAttachReconcilerConnectsAbsentAndOfflineTargetsOnly(t *testing.T) {
	transport := &recordingTransport{devices: map[string]string{
		"127.0.0.1:56001": "device",
		"127.0.0.1:56002": "offline",
		"127.0.0.1:56003": "unauthorized",
		"127.0.0.1:56009": "device", // not a target: never touched
	}}
	reconciler, logs := newAttachReconciler(t, []domain.AttachTarget{
		{InstanceID: "ins-absent", ADBPort: 56000},
		{InstanceID: "ins-online", ADBPort: 56001},
		{InstanceID: "ins-offline", ADBPort: 56002},
		{InstanceID: "ins-unauthorized", ADBPort: 56003},
	}, transport)
	worked, err := reconciler.RunOnce(context.Background())
	if err != nil || worked {
		t.Fatalf("RunOnce() = %v, %v", worked, err)
	}
	if !reflect.DeepEqual(transport.connects, []int{56000, 56002}) {
		t.Fatalf("connects = %v, want [56000 56002]", transport.connects)
	}
	if reconciler.Reconnects() != 2 {
		t.Fatalf("Reconnects() = %d", reconciler.Reconnects())
	}
	for _, want := range []string{
		"instanceId=ins-absent", "previousState=absent",
		"instanceId=ins-offline", "previousState=offline",
	} {
		if !strings.Contains(logs.String(), want) {
			t.Fatalf("log %q missing %q", logs.String(), want)
		}
	}
}

func TestAttachReconcilerDoesNotReconnectOnlineTargets(t *testing.T) {
	transport := &recordingTransport{devices: map[string]string{
		"127.0.0.1:56000": "device",
	}}
	reconciler, _ := newAttachReconciler(t, []domain.AttachTarget{
		{InstanceID: "ins-online", ADBPort: 56000},
	}, transport)
	for range 3 {
		if _, err := reconciler.RunOnce(context.Background()); err != nil {
			t.Fatalf("RunOnce() error = %v", err)
		}
	}
	if len(transport.connects) != 0 || reconciler.Reconnects() != 0 {
		t.Fatalf("connects = %v reconnects = %d", transport.connects, reconciler.Reconnects())
	}
}

// Non-published instances never reach the reconciler: the target list is the
// store's (published, available) set, so an empty list means no adb traffic.
func TestAttachReconcilerSkipsTheServerWhenNothingIsPublished(t *testing.T) {
	transport := &recordingTransport{devicesErr: errors.New("must not be called")}
	reconciler, _ := newAttachReconciler(t, nil, transport)
	if _, err := reconciler.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if len(transport.connects) != 0 {
		t.Fatalf("connects = %v", transport.connects)
	}
}

func TestAttachReconcilerKeepsGoingPastAFailedTarget(t *testing.T) {
	transport := &recordingTransport{
		devices:    map[string]string{},
		connectErr: map[int]error{56000: errors.New("failed to connect")},
	}
	reconciler, _ := newAttachReconciler(t, []domain.AttachTarget{
		{InstanceID: "ins-broken", ADBPort: 56000},
		{InstanceID: "ins-outside", ADBPort: 40000},
		{InstanceID: "ins-ok", ADBPort: 56001},
	}, transport)
	_, err := reconciler.RunOnce(context.Background())
	if err == nil ||
		!strings.Contains(err.Error(), "ins-broken") ||
		!strings.Contains(err.Error(), "ins-outside") {
		t.Fatalf("RunOnce() error = %v, want both failures reported", err)
	}
	if !reflect.DeepEqual(transport.connects, []int{56000, 56001}) {
		t.Fatalf("connects = %v", transport.connects)
	}
	if reconciler.Reconnects() != 1 {
		t.Fatalf("Reconnects() = %d", reconciler.Reconnects())
	}
}

func TestAttachReconcilerReportsAnUnreachableServer(t *testing.T) {
	transport := &recordingTransport{devicesErr: errors.New("cannot connect to daemon")}
	reconciler, _ := newAttachReconciler(t, []domain.AttachTarget{
		{InstanceID: "ins", ADBPort: 56000},
	}, transport)
	if _, err := reconciler.RunOnce(context.Background()); err == nil {
		t.Fatal("RunOnce() hid an unreachable provider server")
	}
	if len(transport.connects) != 0 {
		t.Fatalf("connects = %v", transport.connects)
	}
}
