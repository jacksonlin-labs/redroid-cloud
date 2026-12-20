package adb

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

type ProbeClient interface {
	Connect(context.Context, int) (string, error)
	State(context.Context, int) (string, error)
	Shell(context.Context, int, ...string) (string, error)
}

type ReadinessConfig struct {
	Timeout              time.Duration
	ProbeInterval        time.Duration
	ConsecutiveSuccesses int
}

type ReadySnapshot struct {
	Endpoint             string
	State                string
	BootCompleted        bool
	PackageManagerReady  bool
	ConsecutiveSuccesses int
	CheckedAt            time.Time
}

type Readiness struct {
	client               ProbeClient
	timeout              time.Duration
	probeInterval        time.Duration
	consecutiveSuccesses int
	now                  func() time.Time
	wait                 func(context.Context, time.Duration) error
}

func NewReadiness(config ReadinessConfig, client ProbeClient) (*Readiness, error) {
	if client == nil ||
		config.Timeout <= 0 ||
		config.ProbeInterval <= 0 ||
		config.ProbeInterval >= config.Timeout ||
		config.ConsecutiveSuccesses < 1 {
		return nil, ErrInvalidConfig
	}
	return &Readiness{
		client:               client,
		timeout:              config.Timeout,
		probeInterval:        config.ProbeInterval,
		consecutiveSuccesses: config.ConsecutiveSuccesses,
		now:                  time.Now,
		wait:                 waitContext,
	}, nil
}

func (readiness *Readiness) Probe(
	ctx context.Context,
	adbPort int,
) (ReadySnapshot, error) {
	endpoint, err := readiness.client.Connect(ctx, adbPort)
	if err != nil {
		return ReadySnapshot{}, err
	}
	state, err := readiness.client.State(ctx, adbPort)
	if err != nil {
		return ReadySnapshot{
			Endpoint:  endpoint,
			State:     state,
			CheckedAt: readiness.now().UTC(),
		}, err
	}
	boot, err := readiness.client.Shell(ctx, adbPort, "getprop", "sys.boot_completed")
	if err != nil {
		return ReadySnapshot{}, err
	}
	if strings.TrimSpace(boot) != "1" {
		return ReadySnapshot{
			Endpoint:  endpoint,
			State:     state,
			CheckedAt: readiness.now().UTC(),
		}, ErrAndroidNotReady
	}
	packages, err := readiness.client.Shell(
		ctx,
		adbPort,
		"cmd",
		"package",
		"list",
		"packages",
		"android",
	)
	if err != nil {
		return ReadySnapshot{}, err
	}
	packageReady := false
	for _, line := range strings.Split(packages, "\n") {
		if strings.TrimSpace(line) == "package:android" {
			packageReady = true
			break
		}
	}
	snapshot := ReadySnapshot{
		Endpoint:            endpoint,
		State:               state,
		BootCompleted:       true,
		PackageManagerReady: packageReady,
		CheckedAt:           readiness.now().UTC(),
	}
	if !packageReady {
		return snapshot, ErrAndroidNotReady
	}
	return snapshot, nil
}

func (readiness *Readiness) WaitReady(
	ctx context.Context,
	adbPort int,
) (ReadySnapshot, error) {
	waitContext, cancel := context.WithTimeout(ctx, readiness.timeout)
	defer cancel()
	successes := 0
	var last ReadySnapshot
	var lastErr error
	for {
		snapshot, err := readiness.Probe(waitContext, adbPort)
		last = snapshot
		if err == nil {
			successes++
			last.ConsecutiveSuccesses = successes
			if successes >= readiness.consecutiveSuccesses {
				return last, nil
			}
		} else {
			successes = 0
			lastErr = err
		}
		if err := readiness.wait(waitContext, readiness.probeInterval); err != nil {
			if errors.Is(waitContext.Err(), context.DeadlineExceeded) {
				return last, fmt.Errorf(
					"%w: timeout after %s: %v",
					ErrAndroidNotReady,
					readiness.timeout,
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
