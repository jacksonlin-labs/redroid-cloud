package adb

import (
	"context"
	"errors"
	"testing"
	"time"
)

type probeResult struct {
	endpoint string
	state    string
	boot     string
	packages string
	err      error
}

type fakeProbeClient struct {
	results []probeResult
	active  probeResult
}

func (client *fakeProbeClient) Connect(
	_ context.Context,
	_ int,
) (string, error) {
	if len(client.results) == 0 {
		return "", errors.New("no scripted probe")
	}
	client.active = client.results[0]
	client.results = client.results[1:]
	if client.active.err != nil {
		return "", client.active.err
	}
	return client.active.endpoint, nil
}

func (client *fakeProbeClient) State(
	_ context.Context,
	_ int,
) (string, error) {
	return client.active.state, nil
}

func (client *fakeProbeClient) Shell(
	_ context.Context,
	_ int,
	command ...string,
) (string, error) {
	if len(command) > 0 && command[0] == "getprop" {
		return client.active.boot, nil
	}
	return client.active.packages, nil
}

func readyProbe() probeResult {
	return probeResult{
		endpoint: "127.0.0.1:56000",
		state:    "device",
		boot:     "1",
		packages: "package:android\n",
	}
}

func testReadiness(t *testing.T, client ProbeClient, consecutive int) *Readiness {
	t.Helper()
	readiness, err := NewReadiness(ReadinessConfig{
		Timeout:              time.Minute,
		ProbeInterval:        time.Second,
		ConsecutiveSuccesses: consecutive,
	}, client)
	if err != nil {
		t.Fatalf("NewReadiness() error = %v", err)
	}
	readiness.now = func() time.Time {
		return time.Date(2026, time.July, 25, 12, 0, 0, 0, time.UTC)
	}
	readiness.wait = func(context.Context, time.Duration) error { return nil }
	return readiness
}

func TestReadinessRequiresBootPackageManagerAndConsecutiveSuccesses(t *testing.T) {
	notBooted := readyProbe()
	notBooted.boot = "0"
	client := &fakeProbeClient{results: []probeResult{
		notBooted,
		readyProbe(),
		readyProbe(),
	}}
	readiness := testReadiness(t, client, 2)
	snapshot, err := readiness.WaitReady(context.Background(), 56000)
	if err != nil {
		t.Fatalf("WaitReady() error = %v", err)
	}
	if !snapshot.BootCompleted ||
		!snapshot.PackageManagerReady ||
		snapshot.ConsecutiveSuccesses != 2 {
		t.Fatalf("snapshot = %#v", snapshot)
	}
}

func TestReadinessRejectsMissingAndroidPackage(t *testing.T) {
	result := readyProbe()
	result.packages = "package:com.example\n"
	readiness := testReadiness(
		t,
		&fakeProbeClient{results: []probeResult{result}},
		1,
	)
	_, err := readiness.Probe(context.Background(), 56000)
	if !errors.Is(err, ErrAndroidNotReady) {
		t.Fatalf("Probe() error = %v", err)
	}
}

func TestReadinessReturnsParentCancellation(t *testing.T) {
	client := &fakeProbeClient{results: []probeResult{{
		err: ErrUnavailable,
	}}}
	readiness := testReadiness(t, client, 1)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	readiness.wait = waitContext
	_, err := readiness.WaitReady(ctx, 56000)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("WaitReady() error = %v", err)
	}
}
