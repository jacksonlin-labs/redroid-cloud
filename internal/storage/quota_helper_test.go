package storage

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type fakePrivilegedQuota struct {
	mu           sync.Mutex
	applied      []QuotaSpec
	released     []int
	applyError   error
	releaseError error
}

type fakePrivilegedQuarantine struct {
	cleaned []QuarantineSpec
	err     error
}

func (f *fakePrivilegedQuarantine) Cleanup(spec QuarantineSpec) error {
	f.cleaned = append(f.cleaned, spec)
	return f.err
}

func (f *fakePrivilegedQuota) Apply(_ context.Context, spec QuotaSpec) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.applied = append(f.applied, spec)
	return f.applyError
}

func (f *fakePrivilegedQuota) Release(_ context.Context, projectID int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.released = append(f.released, projectID)
	return f.releaseError
}

func TestQuotaHelperClientUsesStructuredUnixSocketProtocol(t *testing.T) {
	root := realTempRoot(t)
	dataRoot := filepath.Join(root, "instances")
	if err := os.Mkdir(dataRoot, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	backend := &fakePrivilegedQuota{}
	handler, err := NewQuotaHelperHandler(dataRoot, 20000, 20009, backend)
	if err != nil {
		t.Fatalf("NewQuotaHelperHandler() error = %v", err)
	}
	client := serveQuotaHelperForTest(t, handler)
	spec := QuotaSpec{
		VolumeSpec: VolumeSpec{
			InstanceID: "ins-one",
			DataPath:   filepath.Join(dataRoot, "ins-one", "data"),
			ProjectID:  20001,
		},
		BlockHardBytes: 8 << 30,
		InodeHardLimit: 1_000_000,
	}
	if err := client.Apply(context.Background(), spec); err != nil {
		t.Fatalf("Apply() error = %v", err)
	}
	if err := client.Release(context.Background(), 20001); err != nil {
		t.Fatalf("Release() error = %v", err)
	}
	if len(backend.applied) != 1 || backend.applied[0] != spec {
		t.Fatalf("applied = %#v, want %#v", backend.applied, spec)
	}
	if len(backend.released) != 1 || backend.released[0] != 20001 {
		t.Fatalf("released = %#v", backend.released)
	}
}

func TestQuotaHelperRejectsOutOfPolicyRequestBeforeBackend(t *testing.T) {
	root := realTempRoot(t)
	dataRoot := filepath.Join(root, "instances")
	if err := os.Mkdir(dataRoot, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	backend := &fakePrivilegedQuota{}
	handler, err := NewQuotaHelperHandler(dataRoot, 20000, 20009, backend)
	if err != nil {
		t.Fatalf("NewQuotaHelperHandler() error = %v", err)
	}
	client := serveQuotaHelperForTest(t, handler)
	err = client.Apply(context.Background(), QuotaSpec{
		VolumeSpec: VolumeSpec{
			InstanceID: "ins-one",
			DataPath:   filepath.Join(dataRoot, "ins-one", "data"),
			ProjectID:  29999,
		},
		BlockHardBytes: 8 << 30,
		InodeHardLimit: 1_000_000,
	})
	if !errors.Is(err, ErrInvalidQuotaSpec) {
		t.Fatalf("Apply() error = %v", err)
	}
	if err := client.Release(context.Background(), 29999); !errors.Is(
		err,
		ErrInvalidQuotaSpec,
	) {
		t.Fatalf("Release() error = %v", err)
	}
	if len(backend.applied) != 0 || len(backend.released) != 0 {
		t.Fatalf("backend received rejected request: %#v %#v", backend.applied, backend.released)
	}
}

func TestQuotaHelperMapsPrivilegedCommandFailure(t *testing.T) {
	root := realTempRoot(t)
	dataRoot := filepath.Join(root, "instances")
	if err := os.Mkdir(dataRoot, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	backend := &fakePrivilegedQuota{applyError: ErrQuotaCommand}
	handler, err := NewQuotaHelperHandler(dataRoot, 20000, 20009, backend)
	if err != nil {
		t.Fatalf("NewQuotaHelperHandler() error = %v", err)
	}
	client := serveQuotaHelperForTest(t, handler)
	err = client.Apply(context.Background(), QuotaSpec{
		VolumeSpec: VolumeSpec{
			InstanceID: "ins-one",
			DataPath:   filepath.Join(dataRoot, "ins-one", "data"),
			ProjectID:  20000,
		},
		BlockHardBytes: 8 << 30,
		InodeHardLimit: 1_000_000,
	})
	if !errors.Is(err, ErrQuotaCommand) {
		t.Fatalf("Apply() error = %v", err)
	}
}

func TestQuotaHelperRunsStructuredQuarantineCleanup(t *testing.T) {
	root := realTempRoot(t)
	dataRoot := filepath.Join(root, "instances")
	quarantineRoot := filepath.Join(root, "quarantine")
	for _, path := range []string{dataRoot, quarantineRoot} {
		if err := os.Mkdir(path, 0o750); err != nil {
			t.Fatalf("Mkdir(%s) error = %v", path, err)
		}
	}
	quota := &fakePrivilegedQuota{}
	quarantine := &fakePrivilegedQuarantine{}
	handler, err := NewQuotaHelperHandlerWithCleanup(
		dataRoot,
		quarantineRoot,
		20000,
		20009,
		quota,
		quarantine,
	)
	if err != nil {
		t.Fatalf("NewQuotaHelperHandlerWithCleanup() error = %v", err)
	}
	client := serveQuotaHelperForTest(t, handler)
	target, err := domain.QuarantinePath(
		quarantineRoot,
		"ins-one",
		"op-one",
	)
	if err != nil {
		t.Fatalf("QuarantinePath() error = %v", err)
	}
	spec := QuarantineSpec{
		VolumeSpec: VolumeSpec{
			InstanceID: "ins-one",
			DataPath:   filepath.Join(dataRoot, "ins-one", "data"),
			ProjectID:  20000,
		},
		OperationID:    "op-one",
		QuarantinePath: target,
	}
	if err := client.Cleanup(spec); err != nil {
		t.Fatalf("Cleanup() error = %v", err)
	}
	if len(quarantine.cleaned) != 1 || quarantine.cleaned[0] != spec {
		t.Fatalf("cleaned = %#v, want %#v", quarantine.cleaned, spec)
	}
}

func serveQuotaHelperForTest(t *testing.T, handler http.Handler) *QuotaHelperClient {
	t.Helper()
	client, err := NewQuotaHelperClient("/run/redroid-controller/quota.sock")
	if err != nil {
		t.Fatalf("NewQuotaHelperClient() error = %v", err)
	}
	client.client = &http.Client{Transport: handlerRoundTripper{handler: handler}}
	return client
}

type handlerRoundTripper struct {
	handler http.Handler
}

func (transport handlerRoundTripper) RoundTrip(
	request *http.Request,
) (*http.Response, error) {
	recorder := httptest.NewRecorder()
	transport.handler.ServeHTTP(recorder, request)
	return recorder.Result(), nil
}

func TestQuotaHelperNoLongerServesGuestDiskRoutes(t *testing.T) {
	// The loop image was mounted in the helper's private mount namespace, so
	// containers never saw it; the routes were retired on 2026-09-25.
	handler, err := NewQuotaHelperHandler(t.TempDir(), 20000, 20009, &fakePrivilegedQuota{})
	if err != nil {
		t.Fatalf("NewQuotaHelperHandler() error = %v", err)
	}
	for _, path := range []string{"/v1/disk/ensure", "/v1/disk/grow", "/v1/disk/unmount"} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}")))
		if recorder.Code != http.StatusNotFound {
			t.Fatalf("%s status = %d", path, recorder.Code)
		}
	}
}
