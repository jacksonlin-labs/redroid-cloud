package proxyrouter

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type fakeState struct {
	state           domain.ProxyRouterState
	loadErr         error
	backfillCount   int
	backfillCalls   int
	backfillErr     error
	backfillNetwork domain.InstanceNetworkPolicy
	releaseCount    int
	releaseCalls    int
	releaseErr      error
	releaseAtLoad   func()
}

func (fake *fakeState) BackfillContainerIPs(
	_ context.Context,
	policy domain.InstanceNetworkPolicy,
) (int, error) {
	fake.backfillCalls++
	fake.backfillNetwork = policy
	return fake.backfillCount, fake.backfillErr
}

func (fake *fakeState) LoadProxyRouterState(
	context.Context,
) (domain.ProxyRouterState, error) {
	return fake.state, fake.loadErr
}

func (fake *fakeState) ReleaseRetiredContainerIPs(
	_ context.Context,
	_ time.Time,
) (int, error) {
	fake.releaseCalls++
	if fake.releaseAtLoad != nil {
		fake.releaseAtLoad()
	}
	return fake.releaseCount, fake.releaseErr
}

type fakeReloader struct {
	calls int
	paths []string
	err   error
}

func (fake *fakeReloader) Reload(_ context.Context, path string) error {
	fake.calls++
	fake.paths = append(fake.paths, path)
	return fake.err
}

func newTestSyncer(
	t *testing.T,
	state *fakeState,
	client *fakeReloader,
) (*Syncer, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.yaml")
	syncer, err := NewSyncer(state, client, testSettings(), path)
	if err != nil {
		t.Fatalf("NewSyncer() error = %v", err)
	}
	return syncer, path
}

func TestSyncWritesAndReloadsOnFirstRun(t *testing.T) {
	state := &fakeState{state: domain.ProxyRouterState{
		Profiles: []domain.ProxyProfile{hongKongProfile()},
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2", ProxyProfileID: "hk-cdp-7897"},
		},
	}}
	client := &fakeReloader{}
	syncer, path := newTestSyncer(t, state, client)

	changed, err := syncer.Sync(context.Background())
	if err != nil {
		t.Fatalf("Sync() error = %v", err)
	}
	if !changed || client.calls != 1 || client.paths[0] != path {
		t.Fatalf("changed = %v, reloads = %v", changed, client.paths)
	}
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile() error = %v", err)
	}
	lineIndex(t, body, "- SRC-IP-CIDR,172.20.0.2/32,hk-cdp-7897")
}

// A reload swaps the config out from under every instance, so an unchanged
// state must not trigger one just because the loop ticked.
func TestSyncDoesNotReloadWhenNothingChanged(t *testing.T) {
	state := &fakeState{state: domain.ProxyRouterState{
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2"},
		},
	}}
	client := &fakeReloader{}
	syncer, _ := newTestSyncer(t, state, client)

	if _, err := syncer.Sync(context.Background()); err != nil {
		t.Fatalf("first Sync() error = %v", err)
	}
	changed, err := syncer.Sync(context.Background())
	if err != nil {
		t.Fatalf("second Sync() error = %v", err)
	}
	if changed || client.calls != 1 {
		t.Fatalf("changed = %v, reloads = %d", changed, client.calls)
	}
}

// Releasing an address before the router has stopped routing on it is the whole
// cross-wiring failure: the next instance to take the address would inherit the
// old egress. The release must come after a successful reload.
func TestSyncReleasesAddressesOnlyAfterTheReload(t *testing.T) {
	state := &fakeState{
		state: domain.ProxyRouterState{
			Assignments: []domain.ProxyRouterAssignment{
				{InstanceID: "ins-a", ContainerIP: "172.20.0.2"},
			},
		},
		releaseCount: 1,
	}
	client := &fakeReloader{}
	syncer, _ := newTestSyncer(t, state, client)
	reloadsAtRelease := -1
	state.releaseAtLoad = func() { reloadsAtRelease = client.calls }

	if _, err := syncer.Sync(context.Background()); err != nil {
		t.Fatalf("Sync() error = %v", err)
	}
	if reloadsAtRelease != 1 {
		t.Fatalf("addresses were released after %d reloads", reloadsAtRelease)
	}
}

func TestSyncKeepsAddressesWhenTheRouterCannotBeReloaded(t *testing.T) {
	state := &fakeState{
		state: domain.ProxyRouterState{
			Assignments: []domain.ProxyRouterAssignment{
				{InstanceID: "ins-a", ContainerIP: "172.20.0.2"},
			},
		},
		releaseCount: 1,
	}
	client := &fakeReloader{err: ErrRouterUnavailable}
	syncer, _ := newTestSyncer(t, state, client)

	if _, err := syncer.Sync(context.Background()); !errors.Is(
		err,
		ErrRouterUnavailable,
	) {
		t.Fatalf("Sync() error = %v", err)
	}
	if state.releaseCalls != 0 {
		t.Fatal("addresses were released while the router still had the old rules")
	}
}

// A state the renderer refuses must leave the previous config in place; half a
// rule set is worse than a stale one.
func TestSyncLeavesTheConfigAloneWhenTheStateIsInvalid(t *testing.T) {
	state := &fakeState{state: domain.ProxyRouterState{
		Assignments: []domain.ProxyRouterAssignment{
			{InstanceID: "ins-a", ContainerIP: "172.20.0.2"},
		},
	}}
	client := &fakeReloader{}
	syncer, path := newTestSyncer(t, state, client)
	if _, err := syncer.Sync(context.Background()); err != nil {
		t.Fatalf("Sync() error = %v", err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile() error = %v", err)
	}

	state.state.Assignments = append(
		state.state.Assignments,
		domain.ProxyRouterAssignment{InstanceID: "ins-b", ContainerIP: "10.0.0.5"},
	)
	if _, err := syncer.Sync(context.Background()); err == nil {
		t.Fatal("Sync() accepted an address outside the managed subnet")
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile() error = %v", err)
	}
	if string(before) != string(after) {
		t.Fatal("a rejected state still rewrote the config")
	}
	if client.calls != 1 {
		t.Fatalf("reloads = %d", client.calls)
	}
}

// An instance that predates the router holds no address, and nothing else ever
// assigns one - addresses are handed out at reservation time. Without the
// backfill its container could never be rebuilt.
func TestSyncBackfillsAddressesBeforeRendering(t *testing.T) {
	state := &fakeState{backfillCount: 2}
	client := &fakeReloader{}
	syncer, _ := newTestSyncer(t, state, client)

	changed, err := syncer.Sync(context.Background())
	if err != nil {
		t.Fatalf("Sync() error = %v", err)
	}
	if state.backfillCalls != 1 {
		t.Fatalf("backfill calls = %d", state.backfillCalls)
	}
	if state.backfillNetwork != testSettings().Network {
		t.Fatalf("backfill used %#v", state.backfillNetwork)
	}
	if !changed {
		t.Fatal("a backfill was not reported as work done")
	}
}

func TestSyncStopsWhenAddressesCannotBeBackfilled(t *testing.T) {
	state := &fakeState{backfillErr: errors.New("pool exhausted")}
	client := &fakeReloader{}
	syncer, path := newTestSyncer(t, state, client)

	if _, err := syncer.Sync(context.Background()); err == nil {
		t.Fatal("Sync() ignored a failed backfill")
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a config was written from a state that is known to be incomplete")
	}
	if client.calls != 0 {
		t.Fatalf("reloads = %d", client.calls)
	}
}
