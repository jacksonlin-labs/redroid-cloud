package proxyrouter

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// StateRepository is the Controller state the router config is projected from.
type StateRepository interface {
	BackfillContainerIPs(
		context.Context,
		domain.InstanceNetworkPolicy,
	) (int, error)
	LoadProxyRouterState(context.Context) (domain.ProxyRouterState, error)
	ReleaseRetiredContainerIPs(context.Context, time.Time) (int, error)
}

type reloader interface {
	Reload(context.Context, string) error
}

// Syncer keeps the router config in step with Controller state.
//
// It is safe to run on every reconcile tick: the render is deterministic, so an
// unchanged state writes nothing and reloads nothing.
type Syncer struct {
	state      StateRepository
	client     reloader
	settings   Settings
	configPath string
	now        func() time.Time
}

func NewSyncer(
	state StateRepository,
	client reloader,
	settings Settings,
	configPath string,
) (*Syncer, error) {
	if state == nil || client == nil {
		return nil, errors.New("proxy router state repository and client are required")
	}
	if err := settings.Validate(); err != nil {
		return nil, err
	}
	if !filepath.IsAbs(configPath) {
		return nil, fmt.Errorf("%w: config path must be absolute", ErrInvalidSettings)
	}
	return &Syncer{
		state:      state,
		client:     client,
		settings:   settings,
		configPath: configPath,
		now:        time.Now,
	}, nil
}

// Sync renders the current state, reloads the router when the rendering changed,
// and only then lets retired container IPs be reused.
//
// The ordering matters. An address stays allocated until the router has been
// reloaded without it, because Docker recycles addresses: reusing one while the
// old routing rule was still live would silently egress a new instance through
// the deleted instance's proxy.
// The bool reports whether this pass changed anything, so a caller driving it
// from the background loop re-runs immediately and confirms convergence.
func (syncer *Syncer) Sync(ctx context.Context) (bool, error) {
	// Instances created before egress moved to the host router hold no address.
	// Give them one first, or they render as nothing and their containers can
	// never be rebuilt.
	backfilled, err := syncer.state.BackfillContainerIPs(ctx, syncer.settings.Network)
	if err != nil {
		return false, fmt.Errorf("backfill container IPs: %w", err)
	}
	state, err := syncer.state.LoadProxyRouterState(ctx)
	if err != nil {
		return false, fmt.Errorf("load proxy router state: %w", err)
	}
	rendered, err := Render(syncer.settings, state)
	if err != nil {
		return false, fmt.Errorf("render proxy router config: %w", err)
	}
	changed, err := syncer.write(rendered)
	if err != nil {
		return false, err
	}
	if changed {
		if err := syncer.client.Reload(ctx, syncer.configPath); err != nil {
			return false, err
		}
	}
	released, err := syncer.state.ReleaseRetiredContainerIPs(ctx, syncer.now().UTC())
	if err != nil {
		return changed, fmt.Errorf("release retired container IPs: %w", err)
	}
	return changed || released > 0 || backfilled > 0, nil
}

// write replaces the config atomically and reports whether the content moved.
func (syncer *Syncer) write(rendered []byte) (bool, error) {
	current, err := os.ReadFile(syncer.configPath)
	if err == nil && bytes.Equal(current, rendered) {
		return false, nil
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return false, fmt.Errorf("read proxy router config: %w", err)
	}
	directory := filepath.Dir(syncer.configPath)
	temporary, err := os.CreateTemp(directory, ".config-*.yaml")
	if err != nil {
		return false, fmt.Errorf("create proxy router config: %w", err)
	}
	name := temporary.Name()
	defer os.Remove(name)
	if _, err := temporary.Write(rendered); err != nil {
		temporary.Close()
		return false, fmt.Errorf("write proxy router config: %w", err)
	}
	if err := temporary.Sync(); err != nil {
		temporary.Close()
		return false, fmt.Errorf("sync proxy router config: %w", err)
	}
	if err := temporary.Close(); err != nil {
		return false, fmt.Errorf("close proxy router config: %w", err)
	}
	// The router runs as its own user and only ever reads this file.
	if err := os.Chmod(name, 0o640); err != nil {
		return false, fmt.Errorf("chmod proxy router config: %w", err)
	}
	if err := os.Rename(name, syncer.configPath); err != nil {
		return false, fmt.Errorf("replace proxy router config: %w", err)
	}
	return true, nil
}
