package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/application"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/dockerhub"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/proxycheck"
)

const testMutationToken = "0123456789abcdef0123456789abcdef"
const testPlatformSigningKey = "platform-signing-key-0123456789abcdef"

type fakeProvisionService struct {
	request application.ProvisionRequest
	called  bool
}

func TestCapacityValueShowsReserveUsableAndAvailable(t *testing.T) {
	value := capacityValue(2_000, 8_000, 1_000)
	for key, expected := range map[string]int64{
		"used": 2_000, "total": 8_000, "reserved": 1_000,
		"usable": 7_000, "available": 5_000,
	} {
		if value[key] != expected {
			t.Fatalf("capacityValue()[%q] = %d, want %d", key, value[key], expected)
		}
	}
}

func TestWriteDomainErrorIncludesCapacityDetail(t *testing.T) {
	api := &mutationAPI{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	response := httptest.NewRecorder()
	api.writeDomainError(response, &domain.CapacityExceededError{
		Resource: "memoryBytes", Used: 3_000, Candidate: 2_000, Usable: 4_000,
	})
	if response.Code != http.StatusConflict {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusConflict)
	}
	var body struct {
		Error struct {
			Code    string         `json:"code"`
			Details map[string]any `json:"details"`
		} `json:"error"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if body.Error.Code != "CAPACITY_EXHAUSTED" || body.Error.Details["resource"] != "memoryBytes" || body.Error.Details["available"] != float64(1_000) {
		t.Fatalf("unexpected capacity error response: %#v", body)
	}
}

func (service *fakeProvisionService) Provision(
	_ context.Context,
	request application.ProvisionRequest,
) (application.ProvisionResult, error) {
	service.called = true
	service.request = request
	return application.ProvisionResult{
		Reservation: domain.Reservation{
			InstanceID:  "ins-one",
			OperationID: "op-one",
			ADBPort:     56000,
			ProjectID:   20000,
		},
		LeaseExpiresAt: time.Date(2026, time.July, 25, 14, 0, 0, 0, time.UTC),
	}, nil
}

type fakeLifecycleScheduler struct {
	request  application.LifecycleRequest
	identity domain.AuditIdentity
}

func (scheduler *fakeLifecycleScheduler) Schedule(
	ctx context.Context,
	request application.LifecycleRequest,
) (domain.OperationTicket, error) {
	scheduler.request = request
	scheduler.identity, _ = domain.AuditIdentityFromContext(ctx)
	return domain.OperationTicket{
		OperationID: "op-stop",
		InstanceID:  request.InstanceID,
		Type:        request.Type,
		Status:      domain.OperationQueued,
	}, nil
}

type fakeMutationRepository struct {
	requeued       string
	image          domain.ImageCatalogEntry
	deletedImage   string
	deleteImageErr error

	deletedProxyProfile      string
	deleteProxyProfileErr    error
	deletedResourceProfile   string
	deleteResourceProfileErr error
	resource                 domain.ResourceProfile
	device                   domain.DeviceProfile
	rename                   string
	purged                   string
	purgeErr                 error
	catalog                  domain.CatalogSnapshot
	instance                 domain.InstanceView
}

func (repository *fakeMutationRepository) DeleteImage(
	_ context.Context,
	id string,
	_ time.Time,
) error {
	repository.deletedImage = id
	return repository.deleteImageErr
}

func (repository *fakeMutationRepository) DeleteResourceProfile(
	_ context.Context,
	id string,
	_ time.Time,
) error {
	repository.deletedResourceProfile = id
	return repository.deleteResourceProfileErr
}

func (repository *fakeMutationRepository) DeleteProxyProfile(
	_ context.Context,
	id string,
	_ time.Time,
) error {
	repository.deletedProxyProfile = id
	return repository.deleteProxyProfileErr
}

type fakeImageDiscovery struct {
	images []docker.ImageSummary
}

func (discovery fakeImageDiscovery) ListImages(
	context.Context,
	bool,
) ([]docker.ImageSummary, error) {
	return discovery.images, nil
}

type fakeImageRegistry struct {
	tags []dockerhub.Tag
}

func (registry fakeImageRegistry) ListTags(
	context.Context,
	string,
	string,
	int,
) ([]dockerhub.Tag, error) {
	return registry.tags, nil
}

type fakeImagePuller struct {
	pulled chan string
}

type fakeImageRemover struct {
	removed chan string
}

func (remover fakeImageRemover) RemoveImage(
	_ context.Context,
	reference string,
) error {
	remover.removed <- reference
	return nil
}

func (puller fakeImagePuller) PullImage(
	_ context.Context,
	repository string,
	tag string,
	platform string,
) error {
	puller.pulled <- repository + ":" + tag + "@" + platform
	return nil
}

type cancelableImagePuller struct {
	started  chan struct{}
	canceled chan struct{}
}

func (puller cancelableImagePuller) PullImage(
	ctx context.Context,
	_ string,
	_ string,
	_ string,
) error {
	puller.started <- struct{}{}
	<-ctx.Done()
	puller.canceled <- struct{}{}
	return ctx.Err()
}

type recordedAuditEvent struct {
	action   string
	targetID string
	result   string
}

type fakeAuditRecorder struct {
	events chan recordedAuditEvent
}

func (recorder fakeAuditRecorder) RecordAuditEvent(
	_ context.Context,
	action string,
	_ string,
	targetID string,
	result string,
	_ map[string]any,
	_ time.Time,
) error {
	recorder.events <- recordedAuditEvent{
		action: action, targetID: targetID, result: result,
	}
	return nil
}

func (repository *fakeMutationRepository) GetInstance(
	context.Context,
	string,
) (domain.InstanceView, error) {
	if repository.instance.ID != "" {
		return repository.instance, nil
	}
	return domain.InstanceView{ID: "ins-one"}, nil
}

func (*fakeMutationRepository) GetOperation(
	context.Context,
	string,
) (domain.OperationView, error) {
	return domain.OperationView{ID: "op-one"}, nil
}

func (*fakeMutationRepository) ListOperations(
	_ context.Context,
	filter domain.OperationFilter,
) (domain.OperationPage, error) {
	return domain.OperationPage{
		Operations: []domain.OperationView{{
			ID:         "op-one",
			InstanceID: "ins-one",
			Type:       domain.OperationCreate,
			Status:     domain.OperationRunning,
		}},
		Total:  1,
		Limit:  filter.Limit,
		Offset: filter.Offset,
	}, nil
}

func (*fakeMutationRepository) ListInstances(
	context.Context,
) ([]domain.InstanceView, error) {
	return []domain.InstanceView{{ID: "ins-one"}}, nil
}

func (*fakeMutationRepository) ListQuarantines(
	context.Context,
	domain.QuarantineStatus,
	int,
) ([]domain.QuarantineView, error) {
	return []domain.QuarantineView{}, nil
}

func (*fakeMutationRepository) ListAuditEvents(
	context.Context,
	int,
) ([]domain.AuditEventView, error) {
	return []domain.AuditEventView{}, nil
}

func (*fakeMutationRepository) ControlPlaneMetrics(
	context.Context,
) (domain.ControlPlaneMetrics, error) {
	return domain.ControlPlaneMetrics{
		InstancesByState:   map[domain.InstanceState]int{domain.StateAvailable: 1},
		OperationsByStatus: map[domain.OperationStatus]int{domain.OperationSucceeded: 1},
		LeasesByStatus:     map[domain.LeaseStatus]int{domain.LeaseActive: 1},
		QuarantinesByState: map[domain.QuarantineStatus]int{},
		ActiveADBPorts:     1,
		ActiveProjectIDs:   1,
	}, nil
}

func (*fakeMutationRepository) CapacityUsage(
	context.Context,
) (domain.CapacityUsage, error) {
	return domain.CapacityUsage{}, nil
}

func (repository *fakeMutationRepository) Catalog(
	context.Context,
) (domain.CatalogSnapshot, error) {
	return repository.catalog, nil
}

func (repository *fakeMutationRepository) UpsertImage(
	_ context.Context,
	entry domain.ImageCatalogEntry,
	_ time.Time,
) error {
	repository.image = entry
	return nil
}

func (repository *fakeMutationRepository) UpsertResourceProfile(
	_ context.Context,
	profile domain.ResourceProfile,
	_ time.Time,
) error {
	repository.resource = profile
	return nil
}

func (*fakeMutationRepository) UpsertProxyProfile(
	context.Context,
	domain.ProxyProfile,
	time.Time,
) error {
	return nil
}

func (repository *fakeMutationRepository) UpsertDeviceProfile(
	_ context.Context,
	profile domain.DeviceProfile,
	_ time.Time,
) error {
	repository.device = profile
	return nil
}

func (*fakeMutationRepository) RenewLease(
	context.Context,
	string,
	time.Time,
	time.Time,
) error {
	return nil
}

func (*fakeMutationRepository) RequestOperationCancel(
	context.Context,
	string,
	time.Time,
) error {
	return nil
}

func (repository *fakeMutationRepository) RequeueFailedQuarantineCleanup(
	_ context.Context,
	id string,
	_ bool,
	_ time.Time,
) error {
	repository.requeued = id
	return nil
}

func (repository *fakeMutationRepository) RenameInstance(
	_ context.Context,
	id string,
	_ string,
	_ time.Time,
) error {
	repository.rename = id
	return nil
}

func (repository *fakeMutationRepository) PurgeInstance(
	_ context.Context,
	id string,
	_ time.Time,
) error {
	repository.purged = id
	return repository.purgeErr
}

type fakeReconfigurer struct {
	request application.ReconfigureRequest
	result  domain.ReconfigureResult
	err     error
}

func (service *fakeReconfigurer) Reconfigure(
	_ context.Context,
	request application.ReconfigureRequest,
) (domain.ReconfigureResult, error) {
	service.request = request
	if service.err != nil {
		return domain.ReconfigureResult{}, service.err
	}
	return service.result, nil
}

func mutationHandler(
	t *testing.T,
	provisioner ProvisionService,
	lifecycle LifecycleScheduler,
	repository MutationRepository,
) http.Handler {
	return mutationHandlerWithReconfigurer(
		t,
		provisioner,
		lifecycle,
		repository,
		&fakeReconfigurer{},
	)
}

func mutationHandlerWithReconfigurer(
	t *testing.T,
	provisioner ProvisionService,
	lifecycle LifecycleScheduler,
	repository MutationRepository,
	reconfigurer InstanceReconfigurer,
) http.Handler {
	t.Helper()
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token:              testMutationToken,
				PlatformSigningKey: testPlatformSigningKey,
				DefaultTTL:         2 * time.Hour,
				MaxTTL:             24 * time.Hour,
				ReclaimPolicy:      domain.ReclaimResetThenStop,
				PublicationEnabled: true,
			},
			Provisioner:  provisioner,
			Lifecycle:    lifecycle,
			Reconfigurer: reconfigurer,
			Repository:   repository,
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	return handler
}

func signPlatformRequest(request *http.Request, actor, correlation string, at time.Time) {
	timestamp := at.UTC().Format(time.RFC3339)
	request.Header.Set(platformActorHeader, actor)
	request.Header.Set(platformSourceHeader, "platform")
	request.Header.Set(platformCorrelationHeader, correlation)
	request.Header.Set(platformTimestampHeader, timestamp)
	request.Header.Set("Idempotency-Key", "idem-"+correlation)
	canonical := strings.Join([]string{
		timestamp, request.Method, request.URL.RequestURI(), actor, "platform", correlation,
	}, "\n")
	mac := hmac.New(sha256.New, []byte(testPlatformSigningKey))
	_, _ = mac.Write([]byte(canonical))
	request.Header.Set(platformSignatureHeader, hex.EncodeToString(mac.Sum(nil)))
}

func TestMutationAPIPropagatesVerifiedPlatformIdentity(t *testing.T) {
	scheduler := &fakeLifecycleScheduler{}
	handler := mutationHandler(t, &fakeProvisionService{}, scheduler, &fakeMutationRepository{})
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances/ins-one/actions/stop",
		`{}`,
	)
	now := time.Now().UTC()
	signPlatformRequest(request, "user-123", "cor-123", now)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if scheduler.identity.Actor != "user-123" || scheduler.identity.Source != "platform" ||
		scheduler.identity.CorrelationID != "cor-123" {
		t.Fatalf("identity=%#v", scheduler.identity)
	}
}

func TestMutationAPIRejectsTamperedPlatformIdentity(t *testing.T) {
	scheduler := &fakeLifecycleScheduler{}
	handler := mutationHandler(t, &fakeProvisionService{}, scheduler, &fakeMutationRepository{})
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances/ins-one/actions/stop",
		`{}`,
	)
	signPlatformRequest(request, "user-123", "cor-123", time.Now().UTC())
	request.Header.Set(platformActorHeader, "user-456")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized || scheduler.request.InstanceID != "" {
		t.Fatalf("status=%d request=%#v", response.Code, scheduler.request)
	}
}

func authorizedRequest(method, path, body string) *http.Request {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer "+testMutationToken)
	return request
}

func TestMutationAPIRequiresBearerTokenBeforeCallingService(t *testing.T) {
	provisioner := &fakeProvisionService{}
	handler := mutationHandler(
		t,
		provisioner,
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
	)
	request := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/instances",
		strings.NewReader(`{}`),
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized || provisioner.called {
		t.Fatalf("status=%d called=%t", response.Code, provisioner.called)
	}
}

func TestImageCandidatesExposeDockerDigestAndInferredRelease(t *testing.T) {
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token:         testMutationToken,
				DefaultTTL:    2 * time.Hour,
				MaxTTL:        24 * time.Hour,
				ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{},
			ImageDiscovery: fakeImageDiscovery{images: []docker.ImageSummary{{
				RepoTags:     []string{"redroid/redroid:12.0.0-latest"},
				RepoDigests:  []string{"redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
				Architecture: "amd64",
				OS:           "linux",
				Size:         123,
			}}},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(http.MethodGet, "/api/v1/catalog/image-candidates", ""))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body struct {
		Candidates []ImageCandidate `json:"candidates"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode candidates: %v", err)
	}
	if len(body.Candidates) != 1 ||
		body.Candidates[0].InferredAndroidRelease != "12" ||
		body.Candidates[0].InferredAPILevel != 31 ||
		!body.Candidates[0].Importable {
		t.Fatalf("candidates=%#v", body.Candidates)
	}
}

func TestImageCandidatesIgnoreDanglingDockerImage(t *testing.T) {
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token:         testMutationToken,
				DefaultTTL:    2 * time.Hour,
				MaxTTL:        24 * time.Hour,
				ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{},
			ImageDiscovery: fakeImageDiscovery{images: []docker.ImageSummary{{
				RepoTags: []string{}, RepoDigests: []string{},
			}}},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(http.MethodGet, "/api/v1/catalog/image-candidates", ""))
	if response.Code != http.StatusOK || response.Body.String() != `{"candidates":[]}`+"\n" {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestRedroidImagesMergeRegistryLocalAndCatalogState(t *testing.T) {
	digest := "redroid/redroid@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	repository := &fakeMutationRepository{catalog: domain.CatalogSnapshot{
		Images: []domain.ImageCatalogEntry{{ImageDigest: digest}},
	}}
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   repository,
			ImageDiscovery: fakeImageDiscovery{images: []docker.ImageSummary{{
				RepoTags:    []string{"redroid/redroid:15.0.0-latest"},
				RepoDigests: []string{digest}, Architecture: "amd64", OS: "linux", Size: 456,
			}}},
			ImageRegistry: fakeImageRegistry{tags: []dockerhub.Tag{{
				Name: "15.0.0-latest", LastUpdated: time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC),
				Images: []dockerhub.TagImage{{Architecture: "amd64", OS: "linux", Digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", Size: 400}},
			}}},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(http.MethodGet, "/api/v1/catalog/redroid-images", ""))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body struct {
		Images []RedroidImage `json:"images"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode Redroid images: %v", err)
	}
	if len(body.Images) != 1 || body.Images[0].DownloadStatus != "downloaded" ||
		!body.Images[0].AlreadyCataloged || !body.Images[0].Importable ||
		body.Images[0].InferredAndroidRelease != "15" {
		t.Fatalf("images=%#v", body.Images)
	}
}

func TestInferAndroidReleaseSupportsOfficialRedroidTags(t *testing.T) {
	tests := []struct {
		tag     string
		release string
		api     int
	}{
		{tag: "redroid/redroid:16.0.0-latest", release: "16", api: 36},
		{tag: "redroid/redroid:16.0.0_64only-latest", release: "16", api: 36},
		{tag: "redroid/redroid:15.0.0-latest", release: "15", api: 35},
		{tag: "redroid/redroid:15.0.0_64only-latest", release: "15", api: 35},
		{tag: "redroid/redroid:14.0.0-latest", release: "14", api: 34},
		{tag: "redroid/redroid:14.0.0_64only-latest", release: "14", api: 34},
		{tag: "redroid/redroid:13.0.0-latest", release: "13", api: 33},
		{tag: "redroid/redroid:13.0.0_64only-latest", release: "13", api: 33},
		{tag: "redroid/redroid:12.0.0-latest", release: "12", api: 31},
		{tag: "redroid/redroid:12.0.0_64only-latest", release: "12", api: 31},
		{tag: "redroid/redroid:11.0.0-latest", release: "11", api: 30},
		{tag: "redroid/redroid:10.0.0-latest", release: "10", api: 29},
		{tag: "redroid/redroid:9.0.0-latest", release: "9", api: 28},
		{tag: "redroid/redroid:8.1.0-latest", release: "8.1", api: 27},
	}
	for _, test := range tests {
		release, api := inferAndroidRelease(test.tag)
		if release != test.release || api != test.api {
			t.Errorf("inferAndroidRelease(%q) = %q/API %d, want %q/API %d", test.tag, release, api, test.release, test.api)
		}
	}
}

func TestPullRedroidImageStartsValidatedBackgroundDownload(t *testing.T) {
	pulled := make(chan string, 1)
	audits := make(chan recordedAuditEvent, 2)
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{}, ImageDiscovery: fakeImageDiscovery{},
			ImagePuller:   fakeImagePuller{pulled: pulled},
			AuditRecorder: fakeAuditRecorder{events: audits},
			ImageRegistry: fakeImageRegistry{tags: []dockerhub.Tag{{
				Name:   "16.0.0-latest",
				Images: []dockerhub.TagImage{{Architecture: "amd64", OS: "linux", Digest: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"}},
			}}},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-pulls",
		`{"reference":"redroid/redroid:16.0.0-latest"}`,
	))
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	select {
	case value := <-pulled:
		if value != "redroid/redroid:16.0.0-latest@linux/amd64" {
			t.Fatalf("pull=%q", value)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("background pull was not started")
	}
	requested := <-audits
	completed := <-audits
	if requested.action != "catalog.image.pull.requested" ||
		completed.action != "catalog.image.pull.completed" ||
		completed.result != "succeeded" {
		t.Fatalf("audits=%#v %#v", requested, completed)
	}
}

func TestCancelRedroidImagePullInterruptsBackgroundDownload(t *testing.T) {
	puller := cancelableImagePuller{
		started:  make(chan struct{}, 1),
		canceled: make(chan struct{}, 1),
	}
	audits := make(chan recordedAuditEvent, 3)
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{}, ImageDiscovery: fakeImageDiscovery{},
			ImagePuller: puller, AuditRecorder: fakeAuditRecorder{events: audits},
			ImageRegistry: fakeImageRegistry{tags: []dockerhub.Tag{{
				Name: "16.0.0-latest",
				Images: []dockerhub.TagImage{{
					Architecture: "amd64", OS: "linux",
					Digest: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
				}},
			}}},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	reference := "redroid/redroid:16.0.0-latest"
	pullResponse := httptest.NewRecorder()
	handler.ServeHTTP(pullResponse, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-pulls",
		`{"reference":"`+reference+`"}`,
	))
	if pullResponse.Code != http.StatusAccepted {
		t.Fatalf("pull status=%d body=%s", pullResponse.Code, pullResponse.Body.String())
	}
	select {
	case <-puller.started:
	case <-time.After(2 * time.Second):
		t.Fatal("background pull was not started")
	}
	cancelResponse := httptest.NewRecorder()
	handler.ServeHTTP(cancelResponse, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-pulls/cancel",
		`{"reference":"`+reference+`"}`,
	))
	if cancelResponse.Code != http.StatusAccepted ||
		!strings.Contains(cancelResponse.Body.String(), `"status":"canceled"`) {
		t.Fatalf("cancel status=%d body=%s", cancelResponse.Code, cancelResponse.Body.String())
	}
	select {
	case <-puller.canceled:
	case <-time.After(2 * time.Second):
		t.Fatal("background pull context was not canceled")
	}
	secondCancel := httptest.NewRecorder()
	handler.ServeHTTP(secondCancel, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-pulls/cancel",
		`{"reference":"`+reference+`"}`,
	))
	if secondCancel.Code != http.StatusConflict {
		t.Fatalf("second cancel status=%d body=%s", secondCancel.Code, secondCancel.Body.String())
	}
}

func TestRemoveDownloadedRedroidImageRejectsCatalogedDigest(t *testing.T) {
	digest := "redroid/redroid@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
	removed := make(chan string, 1)
	repository := &fakeMutationRepository{catalog: domain.CatalogSnapshot{
		Images: []domain.ImageCatalogEntry{{ID: "android-16", ImageDigest: digest}},
	}}
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   repository,
			ImageDiscovery: fakeImageDiscovery{images: []docker.ImageSummary{{
				RepoTags:    []string{"redroid/redroid:16.0.0-latest"},
				RepoDigests: []string{digest},
			}}},
			ImageRemover:  fakeImageRemover{removed: removed},
			AuditRecorder: fakeAuditRecorder{events: make(chan recordedAuditEvent, 1)},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/redroid-images/remove",
		`{"reference":"redroid/redroid:16.0.0-latest"}`,
	))
	if response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "IMAGE_ALREADY_CATALOGED") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	select {
	case reference := <-removed:
		t.Fatalf("cataloged image was removed: %s", reference)
	default:
	}
}

func TestRemoveDownloadedRedroidImageClearsUnimportedLocalImage(t *testing.T) {
	digest := "redroid/redroid@sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
	reference := "redroid/redroid:16.0.0-latest"
	removed := make(chan string, 1)
	audits := make(chan recordedAuditEvent, 1)
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{},
			ImageDiscovery: fakeImageDiscovery{images: []docker.ImageSummary{{
				RepoTags: []string{reference}, RepoDigests: []string{digest},
			}}},
			ImageRemover:  fakeImageRemover{removed: removed},
			AuditRecorder: fakeAuditRecorder{events: audits},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/redroid-images/remove",
		`{"reference":"`+reference+`"}`,
	))
	if response.Code != http.StatusOK ||
		!strings.Contains(response.Body.String(), `"status":"removed"`) {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := <-removed; got != reference {
		t.Fatalf("removed reference = %q", got)
	}
	if audit := <-audits; audit.action != "catalog.image.local.removed" {
		t.Fatalf("audit = %#v", audit)
	}
}

// The self-built identity and GMS images are the only other images the console
// owns, and the third image tab clears them through this same endpoint. An
// image belonging to another service - the observability stack, say - still has
// to be refused.
func TestRemoveDownloadedRedroidImageClearsSelfBuiltImages(t *testing.T) {
	digest := "redroid-cloud/redroid@sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	reference := "redroid-cloud/redroid:14.0.0-identity-gms-r2"
	removed := make(chan string, 1)
	audits := make(chan recordedAuditEvent, 1)
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{},
			ImageDiscovery: fakeImageDiscovery{images: []docker.ImageSummary{{
				RepoTags: []string{reference}, RepoDigests: []string{digest},
			}}},
			ImageRemover:  fakeImageRemover{removed: removed},
			AuditRecorder: fakeAuditRecorder{events: audits},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/redroid-images/remove",
		`{"reference":"`+reference+`"}`,
	))
	if response.Code != http.StatusOK ||
		!strings.Contains(response.Body.String(), `"status":"removed"`) {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := <-removed; got != reference {
		t.Fatalf("removed reference = %q", got)
	}
	<-audits
}

type fakeProxyChecker struct {
	result  proxycheck.Result
	err     error
	request chan proxycheck.Request
}

func (checker fakeProxyChecker) Check(
	_ context.Context,
	request proxycheck.Request,
) (proxycheck.Result, error) {
	if checker.request != nil {
		checker.request <- request
	}
	return checker.result, checker.err
}

func proxyCheckHandler(t *testing.T, checker ProxyChecker) http.Handler {
	t.Helper()
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{},
			ProxyChecker: checker,
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	return handler
}

// An upstream that does not answer is the answer, not a transport failure: the
// console shows the reason beside the button, and a 5xx here would look exactly
// like the Controller being down.
func TestCheckProxyProfileReportsAnUnreachableUpstreamAsASuccessfulCheck(t *testing.T) {
	requests := make(chan proxycheck.Request, 1)
	handler := proxyCheckHandler(t, fakeProxyChecker{
		request: requests,
		result: proxycheck.Result{
			Target:    proxycheck.DefaultTarget,
			Failure:   proxycheck.FailureProxyUnreachable,
			LatencyMS: 12,
		},
	})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/proxy-checks",
		`{"mode":"socks5","host":"proxy.internal","port":1080}`,
	))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	body := response.Body.String()
	if !strings.Contains(body, `"reachable":false`) ||
		!strings.Contains(body, proxycheck.FailureProxyUnreachable) {
		t.Fatalf("body=%s", body)
	}
	if got := <-requests; got.Mode != "socks5" || got.Host != "proxy.internal" ||
		got.Port != 1080 {
		t.Fatalf("probed %#v", got)
	}
}

// A reachable upstream must not carry an empty `failure`: the platform's schema
// is a closed enum, "" is not in it, and the whole check came back as a 502
// until this was omitted rather than sent blank.
func TestCheckProxyProfileOmitsTheFailureFieldWhenThereIsNone(t *testing.T) {
	handler := proxyCheckHandler(t, fakeProxyChecker{
		result: proxycheck.Result{
			Reachable: true,
			Target:    proxycheck.DefaultTarget,
			LatencyMS: 57,
		},
	})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/proxy-checks",
		`{"mode":"none"}`,
	))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if _, present := payload["failure"]; present {
		t.Fatalf("a successful check carried a failure field: %s", response.Body.String())
	}
	if _, present := payload["detail"]; present {
		t.Fatalf("a successful check carried a detail field: %s", response.Body.String())
	}
	if payload["reachable"] != true {
		t.Fatalf("body=%s", response.Body.String())
	}
	if _, present := payload["egress"]; present {
		t.Fatalf("a check without a lookup carried an egress field: %s", response.Body.String())
	}
}

func TestCheckProxyProfileReportsTheEgressAddress(t *testing.T) {
	handler := proxyCheckHandler(t, fakeProxyChecker{
		result: proxycheck.Result{
			Reachable: true,
			Target:    proxycheck.DefaultTarget,
			LatencyMS: 57,
			Egress: &proxycheck.Egress{
				IP:      "203.0.113.7",
				Country: "JP",
				Org:     "AS64500 Example",
			},
		},
	})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/proxy-checks",
		`{"mode":"none"}`,
	))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var payload struct {
		Egress map[string]any `json:"egress"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.Egress["ip"] != "203.0.113.7" || payload.Egress["country"] != "JP" {
		t.Fatalf("body=%s", response.Body.String())
	}
	if _, present := payload.Egress["city"]; present {
		t.Fatalf("an unknown city was sent blank: %s", response.Body.String())
	}
}

func TestCheckProxyProfileRefusesAProfileItCannotProbe(t *testing.T) {
	handler := proxyCheckHandler(t, fakeProxyChecker{
		err: errors.New("unsupported proxy mode"),
	})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/proxy-checks",
		`{"mode":"pac","host":"proxy.internal","port":1080}`,
	))
	if response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "INVALID_PROXY_PROFILE") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

// Without a checker wired in, the endpoint has to say so rather than answering
// "unreachable" for every profile on the host.
func TestCheckProxyProfileReportsAMissingChecker(t *testing.T) {
	handler := proxyCheckHandler(t, nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/proxy-checks",
		`{"mode":"none"}`,
	))
	if response.Code != http.StatusServiceUnavailable ||
		!strings.Contains(response.Body.String(), "PROXY_CHECK_UNAVAILABLE") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestRemoveDownloadedRedroidImageRefusesForeignRepositories(t *testing.T) {
	removed := make(chan string, 1)
	handler, err := NewHandlerWithMutations(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
		MutationDependencies{
			Config: MutationConfig{
				Token: testMutationToken, DefaultTTL: 2 * time.Hour,
				MaxTTL: 24 * time.Hour, ReclaimPolicy: domain.ReclaimResetThenStop,
			},
			Provisioner:  &fakeProvisionService{},
			Lifecycle:    &fakeLifecycleScheduler{},
			Reconfigurer: &fakeReconfigurer{},
			Repository:   &fakeMutationRepository{},
			ImageDiscovery: fakeImageDiscovery{images: []docker.ImageSummary{{
				RepoTags: []string{"prom/prometheus:v2.55.0"},
			}}},
			ImageRemover:  fakeImageRemover{removed: removed},
			AuditRecorder: fakeAuditRecorder{events: make(chan recordedAuditEvent, 1)},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/redroid-images/remove",
		`{"reference":"prom/prometheus:v2.55.0"}`,
	))
	if response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "INVALID_IMAGE_REFERENCE") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	select {
	case reference := <-removed:
		t.Fatalf("a foreign image was removed: %s", reference)
	default:
	}
}

func TestRenameInstanceRequiresDisplayNameAndUsesRepository(t *testing.T) {
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	request := authorizedRequest(
		http.MethodPatch,
		"/api/v1/instances/ins-one",
		`{"displayName":"Android 14 Pilot A"}`,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || repository.rename != "ins-one" {
		t.Fatalf("status=%d renamed=%q body=%s", response.Code, repository.rename, response.Body.String())
	}
}

func TestPurgeInstanceUsesRepositoryAndNamesEachRefusal(t *testing.T) {
	for _, testCase := range []struct {
		err    error
		status int
		code   string
	}{
		{nil, http.StatusOK, `"status":"purged"`},
		{domain.ErrInstanceState, http.StatusConflict, "STATE_CONFLICT"},
		{domain.ErrInstanceBusy, http.StatusConflict, "INSTANCE_BUSY"},
		{domain.ErrCleanupPending, http.StatusConflict, "INSTANCE_CLEANUP_PENDING"},
		{domain.ErrExecutionSpecNotFound, http.StatusNotFound, ""},
	} {
		repository := &fakeMutationRepository{purgeErr: testCase.err}
		handler := mutationHandler(
			t,
			&fakeProvisionService{},
			&fakeLifecycleScheduler{},
			repository,
		)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, authorizedRequest(
			http.MethodPost, "/api/v1/instances/ins-one/purge", "",
		))
		if response.Code != testCase.status ||
			!strings.Contains(response.Body.String(), testCase.code) ||
			repository.purged != "ins-one" {
			t.Fatalf("%v: status=%d purged=%q body=%s",
				testCase.err, response.Code, repository.purged, response.Body.String())
		}
	}
}

func TestReconfigureInstanceForwardsThePatchAndReportsTheOperation(t *testing.T) {
	reconfigurer := &fakeReconfigurer{
		result: domain.ReconfigureResult{
			InstanceID: "ins-one",
			Change:     domain.ConfigurationChange{Runtime: true},
			Operation: &domain.OperationTicket{
				OperationID: "op-config",
				InstanceID:  "ins-one",
				Type:        domain.OperationReconfigure,
				Status:      domain.OperationQueued,
			},
		},
	}
	handler := mutationHandlerWithReconfigurer(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
		reconfigurer,
	)
	request := authorizedRequest(
		http.MethodPatch,
		"/api/v1/instances/ins-one/configuration",
		`{"memoryBytes":6442450944,"publish":false}`,
	)
	request.Header.Set("Idempotency-Key", "config-one")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusAccepted {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if reconfigurer.request.InstanceID != "ins-one" ||
		reconfigurer.request.IdempotencyKey != "config-one" {
		t.Fatalf("request = %+v", reconfigurer.request)
	}
	patch := reconfigurer.request.Patch
	if patch.MemoryBytes == nil || *patch.MemoryBytes != 6442450944 {
		t.Fatalf("memory patch = %+v", patch.MemoryBytes)
	}
	if patch.Publish == nil || *patch.Publish {
		t.Fatalf("publish patch = %+v", patch.Publish)
	}
	if patch.CPUMillicores != nil {
		t.Fatalf("untouched field was sent: %+v", patch.CPUMillicores)
	}
	var body struct {
		Operation struct {
			OperationID string `json:"operationId"`
		} `json:"operation"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if body.Operation.OperationID != "op-config" {
		t.Fatalf("operation = %+v", body.Operation)
	}
}

func TestReconfigureInstanceRejectsEmptyAndUnknownFields(t *testing.T) {
	for name, testCase := range map[string]struct {
		body           string
		idempotencyKey string
		status         int
	}{
		"no idempotency key": {
			body:   `{"memoryBytes":6442450944}`,
			status: http.StatusBadRequest,
		},
		"empty patch": {
			body:           `{}`,
			idempotencyKey: "config-empty",
			status:         http.StatusBadRequest,
		},
		"unknown field": {
			body:           `{"imageId":"android-15"}`,
			idempotencyKey: "config-unknown",
			status:         http.StatusBadRequest,
		},
	} {
		t.Run(name, func(t *testing.T) {
			reconfigurer := &fakeReconfigurer{}
			handler := mutationHandlerWithReconfigurer(
				t,
				&fakeProvisionService{},
				&fakeLifecycleScheduler{},
				&fakeMutationRepository{},
				reconfigurer,
			)
			request := authorizedRequest(
				http.MethodPatch,
				"/api/v1/instances/ins-one/configuration",
				testCase.body,
			)
			if testCase.idempotencyKey != "" {
				request.Header.Set("Idempotency-Key", testCase.idempotencyKey)
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != testCase.status {
				t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
			}
			if reconfigurer.request.InstanceID != "" {
				t.Fatalf("rejected request reached the service: %+v", reconfigurer.request)
			}
		})
	}
}

func TestReconfigureInstanceMapsDomainRejectionsToClientErrors(t *testing.T) {
	for name, testCase := range map[string]struct {
		err    error
		status int
		code   string
	}{
		"quota shrink": {
			err:    domain.ErrQuotaShrinkRejected,
			status: http.StatusBadRequest,
			code:   "QUOTA_SHRINK_REJECTED",
		},
		"nothing changed": {
			err:    domain.ErrConfigurationUnchanged,
			status: http.StatusBadRequest,
			code:   "CONFIGURATION_UNCHANGED",
		},
		"disabled proxy": {
			err:    domain.ErrCatalogNotApproved,
			status: http.StatusConflict,
			code:   "CATALOG_NOT_APPROVED",
		},
		"busy instance": {
			err:    domain.ErrInstanceBusy,
			status: http.StatusConflict,
			code:   "INSTANCE_BUSY",
		},
	} {
		t.Run(name, func(t *testing.T) {
			handler := mutationHandlerWithReconfigurer(
				t,
				&fakeProvisionService{},
				&fakeLifecycleScheduler{},
				&fakeMutationRepository{},
				&fakeReconfigurer{err: testCase.err},
			)
			request := authorizedRequest(
				http.MethodPatch,
				"/api/v1/instances/ins-one/configuration",
				`{"diskBytes":1073741824}`,
			)
			request.Header.Set("Idempotency-Key", "config-error")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != testCase.status {
				t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
			}
			var body struct {
				Error struct {
					Code string `json:"code"`
				} `json:"error"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if body.Error.Code != testCase.code {
				t.Fatalf("code = %q, want %q", body.Error.Code, testCase.code)
			}
		})
	}
}

func TestMutationAPICreatesLeasedInstanceWithIdempotency(t *testing.T) {
	provisioner := &fakeProvisionService{}
	handler := mutationHandler(
		t,
		provisioner,
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
	)
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances",
		`{
			"displayName":"Android 14镜像-Pixel 10 Pro",
			"imageId":"android-14",
			"resourceProfileId":"standard",
			"publish":true,
			"ttlSeconds":3600
		}`,
	)
	request.Header.Set("Idempotency-Key", "request-one")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if !provisioner.called ||
		provisioner.request.IdempotencyKey != "request-one" ||
		provisioner.request.TTL != time.Hour ||
		provisioner.request.Spec.DisplayName != "Android 14镜像-Pixel 10 Pro" ||
		!provisioner.request.Spec.Publish {
		t.Fatalf("request = %#v", provisioner.request)
	}
}

func TestMutationAPICreateForwardsDeviceProfileID(t *testing.T) {
	provisioner := &fakeProvisionService{}
	handler := mutationHandler(
		t,
		provisioner,
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
	)
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances",
		`{
			"imageId":"android-14",
			"resourceProfileId":"standard",
			"deviceProfileId":"pixel-8-a14",
			"publish":true
		}`,
	)
	request.Header.Set("Idempotency-Key", "request-device")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if !provisioner.called ||
		provisioner.request.Spec.DeviceProfileID != "pixel-8-a14" {
		t.Fatalf("request = %#v", provisioner.request)
	}
}

func TestMutationAPICreateRejectsInvalidDeviceProfileID(t *testing.T) {
	provisioner := &fakeProvisionService{}
	handler := mutationHandler(
		t,
		provisioner,
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
	)
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances",
		`{
			"imageId":"android-14",
			"resourceProfileId":"standard",
			"deviceProfileId":"../etc",
			"publish":true
		}`,
	)
	request.Header.Set("Idempotency-Key", "request-bad-device")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if provisioner.called {
		t.Fatalf("provisioner should not be called for an invalid device profile id")
	}
}

func TestMutationAPICreatesManualInstanceWithoutLeaseByDefault(t *testing.T) {
	provisioner := &fakeProvisionService{}
	handler := mutationHandler(
		t,
		provisioner,
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
	)
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances",
		`{"imageId":"android-14","resourceProfileId":"standard","publish":true}`,
	)
	request.Header.Set("Idempotency-Key", "request-manual")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if !provisioner.called || provisioner.request.TTL != 0 {
		t.Fatalf("request = %#v", provisioner.request)
	}
}

func TestMutationAPISchedulesActionAndConfirmsQuarantineRecovery(t *testing.T) {
	lifecycle := &fakeLifecycleScheduler{}
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		lifecycle,
		repository,
	)
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances/ins-one/actions/rebuild",
		`{"resetData":true}`,
	)
	request.Header.Set("Idempotency-Key", "rebuild-one")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusAccepted ||
		lifecycle.request.Type != domain.OperationRebuild ||
		!lifecycle.request.ResetData {
		t.Fatalf(
			"status=%d lifecycle=%#v body=%s",
			response.Code,
			lifecycle.request,
			response.Body.String(),
		)
	}

	request = authorizedRequest(
		http.MethodPost,
		"/api/v1/quarantines/q-one/requeue",
		`{"confirm":"wrong","resetFailureBudget":true}`,
	)
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || repository.requeued != "" {
		t.Fatalf("mismatch status=%d requeued=%q", response.Code, repository.requeued)
	}
	request = authorizedRequest(
		http.MethodPost,
		"/api/v1/quarantines/q-one/requeue",
		`{"confirm":"q-one","resetFailureBudget":true}`,
	)
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || repository.requeued != "q-one" {
		t.Fatalf("status=%d requeued=%q", response.Code, repository.requeued)
	}
}

func TestMutationAPIUpsertsFixedDigestCatalogImage(t *testing.T) {
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	request := authorizedRequest(
		http.MethodPut,
		"/api/v1/catalog/images/android-14",
		`{
			"id":"android-14",
			"name":"Android 14 Pilot",
			"androidRelease":"14",
			"apiLevel":34,
			"imageDigest":"redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			"architecture":"amd64",
			"status":"approved"
		}`,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent ||
		repository.image.ID != "android-14" ||
		repository.image.Name != "Android 14 Pilot" {
		t.Fatalf(
			"status=%d image=%#v body=%s",
			response.Code,
			repository.image,
			response.Body.String(),
		)
	}
}

func TestMutationAPIDeletesUnreferencedCatalogImage(t *testing.T) {
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodDelete,
		"/api/v1/catalog/images/android-14",
		"",
	))
	if response.Code != http.StatusNoContent || repository.deletedImage != "android-14" {
		t.Fatalf("status=%d deleted=%q body=%s", response.Code, repository.deletedImage, response.Body.String())
	}
}

func TestMutationAPIDeletesUnreferencedHardwareProfile(t *testing.T) {
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodDelete,
		"/api/v1/catalog/resource-profiles/spare-phone",
		"",
	))
	if response.Code != http.StatusNoContent ||
		repository.deletedResourceProfile != "spare-phone" {
		t.Fatalf(
			"status=%d deleted=%q body=%s",
			response.Code,
			repository.deletedResourceProfile,
			response.Body.String(),
		)
	}
}

// A profile a live instance still claims must come back as a conflict, not as
// a silent success that would leave the instance unresolvable.
func TestMutationAPIRefusesDeletingAHardwareProfileInUse(t *testing.T) {
	repository := &fakeMutationRepository{
		deleteResourceProfileErr: domain.ErrCatalogInUse,
	}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodDelete,
		"/api/v1/catalog/resource-profiles/standard",
		"",
	))
	if response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "CATALOG_IN_USE") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestMutationAPIUpsertsHardwareDeviceProfile(t *testing.T) {
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	request := authorizedRequest(
		http.MethodPut,
		"/api/v1/catalog/resource-profiles/pixel-10",
		`{
			"id":"pixel-10",
			"name":"Pixel 10",
			"cpuMillicores":2000,
			"memoryBytes":4294967296,
			"memorySwapBytes":4294967296,
			"pidsLimit":4096,
			"diskBytes":8589934592,
			"inodeLimit":1200000,
			"bootProfile":{"width":1080,"height":2424,"dpi":420,"fps":60,"gpuMode":"guest"},
			"status":"approved"
		}`,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent ||
		repository.resource.ID != "pixel-10" ||
		repository.resource.Name != "Pixel 10" ||
		repository.resource.BootProfile.Height != 2424 {
		t.Fatalf(
			"status=%d resource=%#v body=%s",
			response.Code,
			repository.resource,
			response.Body.String(),
		)
	}
}

func TestMutationAPIDeleteActionRequiresStoppedInstance(t *testing.T) {
	lifecycle := &fakeLifecycleScheduler{}
	repository := &fakeMutationRepository{instance: domain.InstanceView{
		ID:            "ins-one",
		DesiredState:  domain.DesiredRunning,
		ObservedState: domain.StateAvailable,
	}}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		lifecycle,
		repository,
	)
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances/ins-one/actions/delete",
		`{}`,
	)
	request.Header.Set("Idempotency-Key", "delete-running")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusConflict || lifecycle.request.Type != "" {
		t.Fatalf(
			"running delete status=%d lifecycle=%#v body=%s",
			response.Code,
			lifecycle.request,
			response.Body.String(),
		)
	}

	repository.instance.DesiredState = domain.DesiredStopped
	repository.instance.ObservedState = domain.StateStopped
	request = authorizedRequest(
		http.MethodPost,
		"/api/v1/instances/ins-one/actions/delete",
		`{}`,
	)
	request.Header.Set("Idempotency-Key", "delete-stopped")
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusAccepted ||
		lifecycle.request.Type != domain.OperationDelete {
		t.Fatalf(
			"stopped delete status=%d lifecycle=%#v body=%s",
			response.Code,
			lifecycle.request,
			response.Body.String(),
		)
	}
}

func TestMutationAPIRejectsResetDataOutsideRebuild(t *testing.T) {
	lifecycle := &fakeLifecycleScheduler{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		lifecycle,
		&fakeMutationRepository{},
	)
	request := authorizedRequest(
		http.MethodPost,
		"/api/v1/instances/ins-one/actions/stop",
		`{"resetData":true}`,
	)
	request.Header.Set("Idempotency-Key", "invalid-stop")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || lifecycle.request.Type != "" {
		t.Fatalf(
			"status=%d lifecycle=%#v body=%s",
			response.Code,
			lifecycle.request,
			response.Body.String(),
		)
	}
}

func TestMutationAPIListsFilteredOperations(t *testing.T) {
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
	)
	request := authorizedRequest(
		http.MethodGet,
		"/api/v1/operations?instanceId=ins-one&status=running&type=create&limit=25&offset=0",
		"",
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	for _, expected := range []string{
		`"id":"op-one"`,
		`"total":1`,
		`"limit":25`,
		`"offset":0`,
	} {
		if !strings.Contains(response.Body.String(), expected) {
			t.Fatalf("body does not contain %s: %s", expected, response.Body.String())
		}
	}
}

func TestMutationAPIUpsertsDeviceProfile(t *testing.T) {
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPut,
		"/api/v1/catalog/device-profiles/galaxy-s24-ultra-a14",
		`{
			"id":"galaxy-s24-ultra-a14",
			"name":"Galaxy S24 Ultra",
			"status":"approved",
			"spec":{
				"brand":"samsung","manufacturer":"samsung","model":"SM-S928B",
				"device":"e3q","productName":"e3qxxx","androidRelease":"14",
				"buildId":"UP1A.231005.007","incremental":"S928BXXU1AXBA",
				"securityPatch":"2025-09-01","serialCharset":"alnum-upper",
				"serialLength":11,"macPrefix":"a4:50:46"
			}
		}`,
	))
	if response.Code != http.StatusNoContent ||
		repository.device.ID != "galaxy-s24-ultra-a14" ||
		repository.device.Spec.Model != "SM-S928B" {
		t.Fatalf(
			"status=%d device=%#v body=%s",
			response.Code,
			repository.device,
			response.Body.String(),
		)
	}
}

// A model containing a space is accepted now - the identity layer carries it -
// but a look-alike is not. U+00A0 survives reDroid's parser and renders like a
// space while equalling nothing it imitates, which is worse than not spoofing.
func TestMutationAPIRejectsDeviceProfileWithALookAlikeSpace(t *testing.T) {
	repository := &fakeMutationRepository{}
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		repository,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPut,
		"/api/v1/catalog/device-profiles/pixel-8-a14",
		`{
			"id":"pixel-8-a14",
			"name":"Pixel 8",
			"status":"approved",
			"spec":{
				"brand":"google","manufacturer":"Google","model":"Pixel\u00a08",
				"device":"shiba","productName":"shiba","androidRelease":"14",
				"buildId":"AP2A.240905.003","incremental":"12231197",
				"securityPatch":"2025-09-05","serialCharset":"alnum-upper",
				"serialLength":12
			}
		}`,
	))
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if repository.device.ID != "" {
		t.Fatalf("a rejected profile still reached the repository: %#v",
			repository.device)
	}
}

func TestMutationAPIRejectsDeviceProfileIDMismatch(t *testing.T) {
	handler := mutationHandler(
		t,
		&fakeProvisionService{},
		&fakeLifecycleScheduler{},
		&fakeMutationRepository{},
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPut,
		"/api/v1/catalog/device-profiles/one",
		`{"id":"two","name":"Two","status":"approved","spec":{
			"brand":"samsung","manufacturer":"samsung","model":"SM-S928B",
			"device":"e3q","productName":"e3qxxx","androidRelease":"14",
			"buildId":"UP1A.231005.007","incremental":"S928BXXU1AXBA",
			"securityPatch":"2025-09-01","serialCharset":"alnum-upper",
			"serialLength":11}}`,
	))
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}
