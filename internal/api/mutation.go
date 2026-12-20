package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/application"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/dockerhub"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/proxycheck"
)

type ProvisionService interface {
	Provision(
		context.Context,
		application.ProvisionRequest,
	) (application.ProvisionResult, error)
}

type LifecycleScheduler interface {
	Schedule(
		context.Context,
		application.LifecycleRequest,
	) (domain.OperationTicket, error)
}

type InstanceReconfigurer interface {
	Reconfigure(
		context.Context,
		application.ReconfigureRequest,
	) (domain.ReconfigureResult, error)
}

type MutationRepository interface {
	GetInstance(context.Context, string) (domain.InstanceView, error)
	ListInstances(context.Context) ([]domain.InstanceView, error)
	GetOperation(context.Context, string) (domain.OperationView, error)
	ListOperations(context.Context, domain.OperationFilter) (domain.OperationPage, error)
	ListQuarantines(
		context.Context,
		domain.QuarantineStatus,
		int,
	) ([]domain.QuarantineView, error)
	ListAuditEvents(context.Context, int) ([]domain.AuditEventView, error)
	ControlPlaneMetrics(context.Context) (domain.ControlPlaneMetrics, error)
	CapacityUsage(context.Context) (domain.CapacityUsage, error)
	Catalog(context.Context) (domain.CatalogSnapshot, error)
	UpsertImage(context.Context, domain.ImageCatalogEntry, time.Time) error
	DeleteImage(context.Context, string, time.Time) error
	UpsertResourceProfile(context.Context, domain.ResourceProfile, time.Time) error
	DeleteResourceProfile(context.Context, string, time.Time) error
	UpsertProxyProfile(context.Context, domain.ProxyProfile, time.Time) error
	DeleteProxyProfile(context.Context, string, time.Time) error
	UpsertDeviceProfile(context.Context, domain.DeviceProfile, time.Time) error
	RenewLease(context.Context, string, time.Time, time.Time) error
	RequestOperationCancel(context.Context, string, time.Time) error
	RequeueFailedQuarantineCleanup(context.Context, string, bool, time.Time) error
	RenameInstance(context.Context, string, string, time.Time) error
	PurgeInstance(context.Context, string, time.Time) error
}

type ImageDiscovery interface {
	ListImages(context.Context, bool) ([]docker.ImageSummary, error)
}

type ImagePuller interface {
	PullImage(context.Context, string, string, string) error
}

type ImageRemover interface {
	RemoveImage(context.Context, string) error
}

type imagePullProgressor interface {
	PullImageWithProgress(
		context.Context,
		string,
		string,
		string,
		docker.PullProgressFunc,
	) error
}

type ImageRegistry interface {
	ListTags(context.Context, string, string, int) ([]dockerhub.Tag, error)
}

// ProxyChecker probes one network profile's upstream from this host. It is an
// interface so the handler can be tested without reaching the network.
type ProxyChecker interface {
	Check(context.Context, proxycheck.Request) (proxycheck.Result, error)
}

type AuditRecorder interface {
	RecordAuditEvent(
		context.Context,
		string,
		string,
		string,
		string,
		map[string]any,
		time.Time,
	) error
}

type ImageCandidate struct {
	Reference              string    `json:"reference"`
	Digest                 string    `json:"digest"`
	Repository             string    `json:"repository"`
	Tag                    string    `json:"tag"`
	Architecture           string    `json:"architecture"`
	OS                     string    `json:"os"`
	SizeBytes              int64     `json:"sizeBytes"`
	CreatedAt              time.Time `json:"createdAt,omitempty"`
	InferredAndroidRelease string    `json:"inferredAndroidRelease,omitempty"`
	InferredAPILevel       int       `json:"inferredApiLevel,omitempty"`
	AlreadyCataloged       bool      `json:"alreadyCataloged"`
	Importable             bool      `json:"importable"`
}

type RedroidImage struct {
	Reference                   string    `json:"reference"`
	Digest                      string    `json:"digest"`
	Repository                  string    `json:"repository"`
	Tag                         string    `json:"tag"`
	Architecture                string    `json:"architecture"`
	OS                          string    `json:"os"`
	SizeBytes                   int64     `json:"sizeBytes"`
	LastUpdatedAt               time.Time `json:"lastUpdatedAt"`
	InferredAndroidRelease      string    `json:"inferredAndroidRelease"`
	InferredAPILevel            int       `json:"inferredApiLevel"`
	DownloadStatus              string    `json:"downloadStatus"`
	AlreadyCataloged            bool      `json:"alreadyCataloged"`
	Importable                  bool      `json:"importable"`
	DownloadedBytes             int64     `json:"downloadedBytes,omitempty"`
	TotalBytes                  int64     `json:"totalBytes,omitempty"`
	DownloadSpeedBytesPerSecond int64     `json:"downloadSpeedBytesPerSecond,omitempty"`
	LastError                   string    `json:"lastError,omitempty"`
}

type imagePullRecord struct {
	Status                      string
	LastError                   string
	UpdatedAt                   time.Time
	DownloadedBytes             int64
	TotalBytes                  int64
	DownloadSpeedBytesPerSecond int64
	generation                  uint64
	cancel                      context.CancelFunc
}

type MutationConfig struct {
	Token              string
	PlatformSigningKey string
	DefaultTTL         time.Duration
	MaxTTL             time.Duration
	ReclaimPolicy      domain.ReclaimPolicy
	PublicationEnabled bool
	Version            string
	Capacity           domain.CapacityPolicy
	ADBPortMin         int
	ADBPortMax         int
	ProjectIDMin       int
	ProjectIDMax       int
}

type MutationDependencies struct {
	Config         MutationConfig
	Provisioner    ProvisionService
	Lifecycle      LifecycleScheduler
	Reconfigurer   InstanceReconfigurer
	Repository     MutationRepository
	ImageDiscovery ImageDiscovery
	ImagePuller    ImagePuller
	ImageRemover   ImageRemover
	ImageRegistry  ImageRegistry
	AuditRecorder  AuditRecorder
	ProxyChecker   ProxyChecker
	ImageBuilder   ImageBuilder
	// Translation tells whether a base image can run arm64 GApps. Without it
	// every x86_64 base is treated as having none, which is the old behaviour.
	Translation TranslationDetector
	// AttachReconnects exposes the attach reconciler's counter on /metrics.
	// Optional: nil when publication or the reconciler is off.
	AttachReconnects func() uint64
}

type mutationAPI struct {
	logger         *slog.Logger
	config         MutationConfig
	provisioner    ProvisionService
	lifecycle      LifecycleScheduler
	reconfigurer   InstanceReconfigurer
	repository     MutationRepository
	imageDiscovery ImageDiscovery
	imagePuller    ImagePuller
	imageRemover   ImageRemover
	imageRegistry  ImageRegistry
	auditRecorder  AuditRecorder
	proxyChecker   ProxyChecker
	imageBuilder   ImageBuilder
	translation    TranslationDetector
	observations   observationReader
	now            func() time.Time
	imagePullMu    sync.Mutex
	imagePulls     map[string]imagePullRecord
	imagePullSeq   uint64
	imageBuildMu   sync.Mutex
	imageBuilds    map[string]imageBuildRecord
	imageBuildSeq  uint64
}

func NewHandlerWithMutations(
	logger *slog.Logger,
	database databasePinger,
	observations observationReader,
	dependencies MutationDependencies,
) (http.Handler, error) {
	if len(dependencies.Config.Token) < 32 ||
		dependencies.Config.DefaultTTL <= 0 ||
		dependencies.Config.MaxTTL < dependencies.Config.DefaultTTL ||
		!dependencies.Config.ReclaimPolicy.Valid() ||
		dependencies.Provisioner == nil ||
		dependencies.Lifecycle == nil ||
		dependencies.Reconfigurer == nil ||
		dependencies.Repository == nil {
		return nil, errors.New("mutation API configuration is invalid")
	}
	handler := newBaseHandler(logger, database, observations)
	handler.observationOnly = false
	handler.routes()
	mutations := &mutationAPI{
		logger:         logger,
		config:         dependencies.Config,
		provisioner:    dependencies.Provisioner,
		lifecycle:      dependencies.Lifecycle,
		reconfigurer:   dependencies.Reconfigurer,
		repository:     dependencies.Repository,
		imageDiscovery: dependencies.ImageDiscovery,
		imagePuller:    dependencies.ImagePuller,
		imageRemover:   dependencies.ImageRemover,
		proxyChecker:   dependencies.ProxyChecker,
		imageBuilder:   dependencies.ImageBuilder,
		translation:    dependencies.Translation,
		imageRegistry:  dependencies.ImageRegistry,
		auditRecorder:  dependencies.AuditRecorder,
		observations:   observations,
		now:            time.Now,
		imagePulls:     map[string]imagePullRecord{},
		imageBuilds:    map[string]imageBuildRecord{},
	}
	handler.mux.Handle(
		"POST /api/v1/instances",
		mutations.authorize(http.HandlerFunc(mutations.createInstance)),
	)
	handler.controlMetrics = dependencies.Repository
	handler.attachReconnects = dependencies.AttachReconnects
	handler.mux.Handle(
		"GET /api/v1/instances/{instanceID}",
		mutations.authorize(http.HandlerFunc(mutations.getInstance)),
	)
	handler.mux.Handle(
		"GET /api/v1/instances",
		mutations.authorize(http.HandlerFunc(mutations.listInstances)),
	)
	handler.mux.Handle(
		"PATCH /api/v1/instances/{instanceID}",
		mutations.authorize(http.HandlerFunc(mutations.renameInstance)),
	)
	handler.mux.Handle(
		"PATCH /api/v1/instances/{instanceID}/configuration",
		mutations.authorize(http.HandlerFunc(mutations.reconfigureInstance)),
	)
	handler.mux.Handle(
		"POST /api/v1/instances/{instanceID}/actions/{action}",
		mutations.authorize(http.HandlerFunc(mutations.scheduleAction)),
	)
	handler.mux.Handle(
		"POST /api/v1/instances/{instanceID}/purge",
		mutations.authorize(http.HandlerFunc(mutations.purgeInstance)),
	)
	handler.mux.Handle(
		"POST /api/v1/instances/{instanceID}/lease/renew",
		mutations.authorize(http.HandlerFunc(mutations.renewLease)),
	)
	handler.mux.Handle(
		"GET /api/v1/operations/{operationID}",
		mutations.authorize(http.HandlerFunc(mutations.getOperation)),
	)
	handler.mux.Handle(
		"GET /api/v1/operations",
		mutations.authorize(http.HandlerFunc(mutations.listOperations)),
	)
	handler.mux.Handle(
		"GET /api/v1/instances/{instanceID}/operations",
		mutations.authorize(http.HandlerFunc(mutations.listInstanceOperations)),
	)
	handler.mux.Handle(
		"POST /api/v1/operations/{operationID}/cancel",
		mutations.authorize(http.HandlerFunc(mutations.cancelOperation)),
	)
	handler.mux.Handle(
		"POST /api/v1/quarantines/{quarantineID}/requeue",
		mutations.authorize(http.HandlerFunc(mutations.requeueQuarantine)),
	)
	handler.mux.Handle(
		"GET /api/v1/quarantines",
		mutations.authorize(http.HandlerFunc(mutations.listQuarantines)),
	)
	handler.mux.Handle(
		"GET /api/v1/audit",
		mutations.authorize(http.HandlerFunc(mutations.listAuditEvents)),
	)
	handler.mux.Handle(
		"GET /api/v1/catalog",
		mutations.authorize(http.HandlerFunc(mutations.getCatalog)),
	)
	handler.mux.Handle(
		"GET /api/v1/catalog/image-candidates",
		mutations.authorize(http.HandlerFunc(mutations.listImageCandidates)),
	)
	handler.mux.Handle(
		"GET /api/v1/catalog/redroid-images",
		mutations.authorize(http.HandlerFunc(mutations.listRedroidImages)),
	)
	handler.mux.Handle(
		"POST /api/v1/catalog/image-pulls",
		mutations.authorize(http.HandlerFunc(mutations.pullRedroidImage)),
	)
	handler.mux.Handle(
		"POST /api/v1/catalog/image-pulls/cancel",
		mutations.authorize(http.HandlerFunc(mutations.cancelRedroidImagePull)),
	)
	handler.mux.Handle(
		"POST /api/v1/catalog/redroid-images/remove",
		mutations.authorize(http.HandlerFunc(mutations.removeRedroidImage)),
	)
	handler.mux.Handle(
		"POST /api/v1/catalog/proxy-checks",
		mutations.authorize(http.HandlerFunc(mutations.checkProxyProfile)),
	)
	handler.mux.Handle(
		"GET /api/v1/catalog/image-builds",
		mutations.authorize(http.HandlerFunc(mutations.listImageBuilds)),
	)
	handler.mux.Handle(
		"POST /api/v1/catalog/image-builds",
		mutations.authorize(http.HandlerFunc(mutations.startImageBuild)),
	)
	handler.mux.Handle(
		"POST /api/v1/catalog/image-builds/cancel",
		mutations.authorize(http.HandlerFunc(mutations.cancelImageBuild)),
	)
	handler.mux.Handle(
		"GET /api/v1/catalog/gms-payloads",
		mutations.authorize(http.HandlerFunc(mutations.listGMSPayloads)),
	)
	handler.mux.Handle(
		"GET /api/v1/dashboard",
		mutations.authorize(http.HandlerFunc(mutations.dashboard)),
	)
	handler.mux.Handle(
		"PUT /api/v1/catalog/images/{catalogID}",
		mutations.authorize(http.HandlerFunc(mutations.upsertImage)),
	)
	handler.mux.Handle(
		"DELETE /api/v1/catalog/images/{catalogID}",
		mutations.authorize(http.HandlerFunc(mutations.deleteImage)),
	)
	handler.mux.Handle(
		"PUT /api/v1/catalog/resource-profiles/{catalogID}",
		mutations.authorize(http.HandlerFunc(mutations.upsertResourceProfile)),
	)
	handler.mux.Handle(
		"DELETE /api/v1/catalog/resource-profiles/{catalogID}",
		mutations.authorize(http.HandlerFunc(mutations.deleteResourceProfile)),
	)
	handler.mux.Handle(
		"PUT /api/v1/catalog/proxy-profiles/{catalogID}",
		mutations.authorize(http.HandlerFunc(mutations.upsertProxyProfile)),
	)
	handler.mux.Handle(
		"DELETE /api/v1/catalog/proxy-profiles/{catalogID}",
		mutations.authorize(http.HandlerFunc(mutations.deleteProxyProfile)),
	)
	handler.mux.Handle(
		"PUT /api/v1/catalog/device-profiles/{catalogID}",
		mutations.authorize(http.HandlerFunc(mutations.upsertDeviceProfile)),
	)
	return handler, nil
}

// authorize accepts the platform bearer token only. The legacy admin console
// had a second, cookie-session path here; it was retired with the console, so
// there is no browser-facing credential on this API any more and no CSRF
// surface to defend.
func (api *mutationAPI) authorize(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		header := request.Header.Get("Authorization")
		const prefix = "Bearer "
		if !strings.HasPrefix(header, prefix) ||
			subtle.ConstantTimeCompare(
				[]byte(strings.TrimPrefix(header, prefix)),
				[]byte(api.config.Token),
			) != 1 {
			writeError(writer, http.StatusUnauthorized, "UNAUTHORIZED")
			return
		}
		ctx := domain.WithAuditIdentity(request.Context(), "api-token", "api")
		if hasPlatformIdentityHeaders(request) {
			identity, ok := api.verifyPlatformIdentity(request)
			if !ok {
				writeError(writer, http.StatusUnauthorized, "INVALID_PLATFORM_SIGNATURE")
				return
			}
			if request.Method != http.MethodGet && request.Method != http.MethodHead &&
				!domain.ValidIdentifier(request.Header.Get("Idempotency-Key")) {
				writeError(writer, http.StatusBadRequest, "IDEMPOTENCY_KEY_REQUIRED")
				return
			}
			ctx = domain.WithCorrelatedAuditIdentity(
				request.Context(), identity.Actor, identity.Source, identity.CorrelationID,
			)
		}
		next.ServeHTTP(writer, request.WithContext(ctx))
	})
}

const (
	platformActorHeader       = "X-Redroid-Actor"
	platformSourceHeader      = "X-Redroid-Source"
	platformCorrelationHeader = "X-Redroid-Correlation-Id"
	platformTimestampHeader   = "X-Redroid-Timestamp"
	platformSignatureHeader   = "X-Redroid-Signature"
)

func hasPlatformIdentityHeaders(request *http.Request) bool {
	for _, name := range []string{
		platformActorHeader, platformSourceHeader, platformCorrelationHeader,
		platformTimestampHeader, platformSignatureHeader,
	} {
		if request.Header.Get(name) != "" {
			return true
		}
	}
	return false
}

func (api *mutationAPI) verifyPlatformIdentity(request *http.Request) (domain.AuditIdentity, bool) {
	if len(api.config.PlatformSigningKey) < 32 {
		return domain.AuditIdentity{}, false
	}
	actor := request.Header.Get(platformActorHeader)
	source := request.Header.Get(platformSourceHeader)
	correlationID := request.Header.Get(platformCorrelationHeader)
	timestampText := request.Header.Get(platformTimestampHeader)
	signature := request.Header.Get(platformSignatureHeader)
	if !domain.ValidIdentifier(actor) || source != "platform" ||
		!domain.ValidIdentifier(correlationID) || timestampText == "" || signature == "" {
		return domain.AuditIdentity{}, false
	}
	timestamp, err := time.Parse(time.RFC3339, timestampText)
	if err != nil || timestamp.Before(api.now().UTC().Add(-5*time.Minute)) ||
		timestamp.After(api.now().UTC().Add(5*time.Minute)) {
		return domain.AuditIdentity{}, false
	}
	canonical := strings.Join([]string{
		timestampText,
		request.Method,
		request.URL.RequestURI(),
		actor,
		source,
		correlationID,
	}, "\n")
	mac := hmac.New(sha256.New, []byte(api.config.PlatformSigningKey))
	_, _ = mac.Write([]byte(canonical))
	expected := hex.EncodeToString(mac.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(signature), []byte(expected)) != 1 {
		return domain.AuditIdentity{}, false
	}
	return domain.AuditIdentity{
		Actor: actor, Source: source, CorrelationID: correlationID,
	}, true
}

type createInstanceBody struct {
	DisplayName       string `json:"displayName,omitempty"`
	ImageID           string `json:"imageId"`
	ResourceProfileID string `json:"resourceProfileId"`
	ProxyProfileID    string `json:"proxyProfileId,omitempty"`
	DeviceProfileID   string `json:"deviceProfileId,omitempty"`
	Publish           bool   `json:"publish"`
	AutomaticReclaim  bool   `json:"automaticReclaim,omitempty"`
	TTLSeconds        int64  `json:"ttlSeconds,omitempty"`
}

func (api *mutationAPI) createInstance(
	writer http.ResponseWriter,
	request *http.Request,
) {
	idempotencyKey := request.Header.Get("Idempotency-Key")
	if !domain.ValidIdentifier(idempotencyKey) {
		writeError(writer, http.StatusBadRequest, "IDEMPOTENCY_KEY_REQUIRED")
		return
	}
	var body createInstanceBody
	if !decodeRequest(writer, request, &body) {
		return
	}
	if body.Publish && !api.config.PublicationEnabled {
		writeError(writer, http.StatusConflict, "PUBLICATION_DISABLED")
		return
	}
	if !domain.ValidIdentifier(body.ImageID) ||
		!domain.ValidIdentifier(body.ResourceProfileID) ||
		(body.ProxyProfileID != "" &&
			!domain.ValidIdentifier(body.ProxyProfileID)) ||
		(body.DeviceProfileID != "" &&
			!domain.ValidIdentifier(body.DeviceProfileID)) {
		writeError(writer, http.StatusBadRequest, "INVALID_REQUEST")
		return
	}
	if body.DisplayName != "" {
		if err := domain.ValidateDisplayName(body.DisplayName); err != nil {
			writeError(writer, http.StatusBadRequest, "INVALID_DISPLAY_NAME")
			return
		}
	}
	var ttl time.Duration
	if body.AutomaticReclaim || body.TTLSeconds != 0 {
		ttl = api.config.DefaultTTL
	}
	if body.TTLSeconds != 0 {
		if body.TTLSeconds < 1 ||
			body.TTLSeconds > int64(api.config.MaxTTL/time.Second) {
			writeError(writer, http.StatusBadRequest, "TTL_OUT_OF_RANGE")
			return
		}
		ttl = time.Duration(body.TTLSeconds) * time.Second
	}
	if ttl < 0 || ttl > api.config.MaxTTL {
		writeError(writer, http.StatusBadRequest, "TTL_OUT_OF_RANGE")
		return
	}
	result, err := api.provisioner.Provision(
		request.Context(),
		application.ProvisionRequest{
			IdempotencyKey: idempotencyKey,
			Spec: domain.CreateSpec{
				DisplayName:       strings.TrimSpace(body.DisplayName),
				ImageID:           body.ImageID,
				ResourceProfileID: body.ResourceProfileID,
				ProxyProfileID:    body.ProxyProfileID,
				DeviceProfileID:   body.DeviceProfileID,
				Publish:           body.Publish,
			},
			TTL:           ttl,
			MaxTTL:        api.config.MaxTTL,
			ReclaimPolicy: api.config.ReclaimPolicy,
		},
	)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writeJSON(writer, http.StatusAccepted, result)
}

type actionBody struct {
	ResetData bool `json:"resetData,omitempty"`
}

func (api *mutationAPI) scheduleAction(
	writer http.ResponseWriter,
	request *http.Request,
) {
	operationType := domain.OperationType(request.PathValue("action"))
	switch operationType {
	case domain.OperationStart,
		domain.OperationStop,
		domain.OperationReset,
		domain.OperationRebuild,
		domain.OperationDelete:
	default:
		writeError(writer, http.StatusNotFound, "ACTION_NOT_FOUND")
		return
	}
	idempotencyKey := request.Header.Get("Idempotency-Key")
	if !domain.ValidIdentifier(idempotencyKey) ||
		!domain.ValidIdentifier(request.PathValue("instanceID")) {
		writeError(writer, http.StatusBadRequest, "IDEMPOTENCY_KEY_REQUIRED")
		return
	}
	var body actionBody
	if request.ContentLength != 0 && !decodeRequest(writer, request, &body) {
		return
	}
	if body.ResetData && operationType != domain.OperationRebuild {
		writeError(writer, http.StatusBadRequest, "INVALID_REQUEST")
		return
	}
	if operationType == domain.OperationDelete {
		instance, err := api.repository.GetInstance(
			request.Context(),
			request.PathValue("instanceID"),
		)
		if err != nil {
			api.writeDomainError(writer, err)
			return
		}
		if instance.ObservedState != domain.StateStopped ||
			instance.DesiredState != domain.DesiredStopped {
			api.writeDomainError(writer, domain.ErrInstanceState)
			return
		}
	}
	ticket, err := api.lifecycle.Schedule(
		request.Context(),
		application.LifecycleRequest{
			InstanceID:     request.PathValue("instanceID"),
			IdempotencyKey: idempotencyKey,
			Type:           operationType,
			ResetData:      body.ResetData,
		},
	)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writeJSON(writer, http.StatusAccepted, ticket)
}

func (api *mutationAPI) getInstance(
	writer http.ResponseWriter,
	request *http.Request,
) {
	view, err := api.repository.GetInstance(
		request.Context(),
		request.PathValue("instanceID"),
	)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, view)
}

func (api *mutationAPI) listInstances(
	writer http.ResponseWriter,
	request *http.Request,
) {
	instances, err := api.repository.ListInstances(request.Context())
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	if instances == nil {
		instances = []domain.InstanceView{}
	}
	writeJSON(writer, http.StatusOK, map[string]any{"instances": instances})
}

func (api *mutationAPI) renameInstance(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body struct {
		DisplayName string `json:"displayName"`
	}
	if !decodeRequest(writer, request, &body) {
		return
	}
	if err := domain.ValidateDisplayName(body.DisplayName); err != nil {
		writeError(writer, http.StatusBadRequest, "INVALID_DISPLAY_NAME")
		return
	}
	if err := api.repository.RenameInstance(
		request.Context(),
		request.PathValue("instanceID"),
		body.DisplayName,
		api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

// purgeInstance removes a deleted instance's record and its operation history.
// Deleting an instance keeps the row; this is the separate, explicit step that
// lets the catalog image it referenced be deleted too.
func (api *mutationAPI) purgeInstance(
	writer http.ResponseWriter,
	request *http.Request,
) {
	instanceID := request.PathValue("instanceID")
	if !domain.ValidIdentifier(instanceID) {
		writeError(writer, http.StatusBadRequest, "INVALID_INSTANCE")
		return
	}
	if err := api.repository.PurgeInstance(
		request.Context(), instanceID, api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, map[string]any{
		"instanceId": instanceID,
		"status":     "purged",
	})
}

func (api *mutationAPI) reconfigureInstance(
	writer http.ResponseWriter,
	request *http.Request,
) {
	instanceID := request.PathValue("instanceID")
	idempotencyKey := request.Header.Get("Idempotency-Key")
	if !domain.ValidIdentifier(idempotencyKey) ||
		!domain.ValidIdentifier(instanceID) {
		writeError(writer, http.StatusBadRequest, "IDEMPOTENCY_KEY_REQUIRED")
		return
	}
	var patch domain.InstanceConfigurationPatch
	if !decodeRequest(writer, request, &patch) {
		return
	}
	if patch.Empty() {
		writeError(writer, http.StatusBadRequest, "CONFIGURATION_UNCHANGED")
		return
	}
	result, err := api.reconfigurer.Reconfigure(
		request.Context(),
		application.ReconfigureRequest{
			InstanceID:     instanceID,
			IdempotencyKey: idempotencyKey,
			Patch:          patch,
		},
	)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writeJSON(writer, http.StatusAccepted, result)
}

func (api *mutationAPI) getOperation(
	writer http.ResponseWriter,
	request *http.Request,
) {
	view, err := api.repository.GetOperation(
		request.Context(),
		request.PathValue("operationID"),
	)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, view)
}

func (api *mutationAPI) listOperations(
	writer http.ResponseWriter,
	request *http.Request,
) {
	filter, ok := operationFilter(writer, request)
	if !ok {
		return
	}
	api.writeOperations(writer, request, filter)
}

func (api *mutationAPI) listInstanceOperations(
	writer http.ResponseWriter,
	request *http.Request,
) {
	filter, ok := operationFilter(writer, request)
	if !ok {
		return
	}
	instanceID := request.PathValue("instanceID")
	if !domain.ValidIdentifier(instanceID) ||
		(filter.InstanceID != "" && filter.InstanceID != instanceID) {
		writeError(writer, http.StatusBadRequest, "INVALID_INSTANCE")
		return
	}
	filter.InstanceID = instanceID
	api.writeOperations(writer, request, filter)
}

func (api *mutationAPI) writeOperations(
	writer http.ResponseWriter,
	request *http.Request,
	filter domain.OperationFilter,
) {
	page, err := api.repository.ListOperations(request.Context(), filter)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	if page.Operations == nil {
		page.Operations = []domain.OperationView{}
	}
	writeJSON(writer, http.StatusOK, page)
}

func operationFilter(
	writer http.ResponseWriter,
	request *http.Request,
) (domain.OperationFilter, bool) {
	limit, ok := listLimit(writer, request)
	if !ok {
		return domain.OperationFilter{}, false
	}
	offset := 0
	if value := request.URL.Query().Get("offset"); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil || parsed < 0 {
			writeError(writer, http.StatusBadRequest, "INVALID_OFFSET")
			return domain.OperationFilter{}, false
		}
		offset = parsed
	}
	filter := domain.OperationFilter{
		InstanceID: request.URL.Query().Get("instanceId"),
		Status:     domain.OperationStatus(request.URL.Query().Get("status")),
		Type:       domain.OperationType(request.URL.Query().Get("type")),
		Limit:      limit,
		Offset:     offset,
	}
	if filter.InstanceID != "" && !domain.ValidIdentifier(filter.InstanceID) {
		writeError(writer, http.StatusBadRequest, "INVALID_INSTANCE")
		return domain.OperationFilter{}, false
	}
	switch filter.Status {
	case "", domain.OperationQueued, domain.OperationRunning,
		domain.OperationRetry, domain.OperationSucceeded,
		domain.OperationFailed, domain.OperationCanceled:
	default:
		writeError(writer, http.StatusBadRequest, "INVALID_STATUS")
		return domain.OperationFilter{}, false
	}
	switch filter.Type {
	case "", domain.OperationCreate, domain.OperationStart,
		domain.OperationStop, domain.OperationReset, domain.OperationRebuild,
		domain.OperationReconfigure, domain.OperationDelete,
		domain.OperationReclaim:
	default:
		writeError(writer, http.StatusBadRequest, "INVALID_TYPE")
		return domain.OperationFilter{}, false
	}
	return filter, true
}

type renewBody struct {
	TTLSeconds int64 `json:"ttlSeconds"`
}

func (api *mutationAPI) renewLease(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body renewBody
	if !decodeRequest(writer, request, &body) {
		return
	}
	if body.TTLSeconds <= 0 ||
		body.TTLSeconds > int64(api.config.MaxTTL/time.Second) {
		writeError(writer, http.StatusBadRequest, "TTL_OUT_OF_RANGE")
		return
	}
	now := api.now().UTC()
	if err := api.repository.RenewLease(
		request.Context(),
		request.PathValue("instanceID"),
		now.Add(time.Duration(body.TTLSeconds)*time.Second),
		now,
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) cancelOperation(
	writer http.ResponseWriter,
	request *http.Request,
) {
	if err := api.repository.RequestOperationCancel(
		request.Context(),
		request.PathValue("operationID"),
		api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

type requeueBody struct {
	Confirm            string `json:"confirm"`
	ResetFailureBudget bool   `json:"resetFailureBudget"`
}

func (api *mutationAPI) requeueQuarantine(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body requeueBody
	if !decodeRequest(writer, request, &body) {
		return
	}
	id := request.PathValue("quarantineID")
	if body.Confirm != id {
		writeError(writer, http.StatusBadRequest, "CONFIRMATION_MISMATCH")
		return
	}
	if err := api.repository.RequeueFailedQuarantineCleanup(
		request.Context(),
		id,
		body.ResetFailureBudget,
		api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) listQuarantines(
	writer http.ResponseWriter,
	request *http.Request,
) {
	status := domain.QuarantineStatus(request.URL.Query().Get("status"))
	switch status {
	case "", domain.QuarantineReserved, domain.QuarantineMoved,
		domain.QuarantineCleaning, domain.QuarantineCleaned,
		domain.QuarantineFailed:
	default:
		writeError(writer, http.StatusBadRequest, "INVALID_STATUS")
		return
	}
	limit, ok := listLimit(writer, request)
	if !ok {
		return
	}
	quarantines, err := api.repository.ListQuarantines(
		request.Context(), status, limit,
	)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	if quarantines == nil {
		quarantines = []domain.QuarantineView{}
	}
	writeJSON(writer, http.StatusOK, map[string]any{"quarantines": quarantines})
}

func (api *mutationAPI) listAuditEvents(
	writer http.ResponseWriter,
	request *http.Request,
) {
	limit, ok := listLimit(writer, request)
	if !ok {
		return
	}
	events, err := api.repository.ListAuditEvents(request.Context(), limit)
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	if events == nil {
		events = []domain.AuditEventView{}
	}
	writeJSON(writer, http.StatusOK, map[string]any{"events": events})
}

func listLimit(
	writer http.ResponseWriter,
	request *http.Request,
) (int, bool) {
	value := request.URL.Query().Get("limit")
	if value == "" {
		return 100, true
	}
	limit, err := strconv.Atoi(value)
	if err != nil || limit < 1 || limit > 1000 {
		writeError(writer, http.StatusBadRequest, "INVALID_LIMIT")
		return 0, false
	}
	return limit, true
}

func (api *mutationAPI) getCatalog(
	writer http.ResponseWriter,
	request *http.Request,
) {
	catalog, err := api.repository.Catalog(request.Context())
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, catalog)
}

var imageReleasePattern = regexp.MustCompile(`(?i)(?:^|[^0-9])(8\.1|9|10|11|12|13|14|15|16)(?:\.0+){0,2}(?:[^0-9]|$)`)

var imageAPILevels = map[string]int{
	"8.1": 27,
	"9":   28,
	"10":  29,
	"11":  30,
	"12":  31,
	"13":  33,
	"14":  34,
	"15":  35,
	"16":  36,
}

func (api *mutationAPI) listImageCandidates(
	writer http.ResponseWriter,
	request *http.Request,
) {
	if api.imageDiscovery == nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE")
		return
	}
	images, err := api.imageDiscovery.ListImages(request.Context(), true)
	if err != nil {
		api.logger.Error("Docker image discovery failed", "error", err)
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE")
		return
	}
	catalog, err := api.repository.Catalog(request.Context())
	if err != nil {
		api.logger.Error("catalog lookup during image discovery failed", "error", err)
		api.writeDomainError(writer, err)
		return
	}
	knownDigests := make(map[string]struct{}, len(catalog.Images))
	for _, image := range catalog.Images {
		knownDigests[image.ImageDigest] = struct{}{}
	}
	result := make([]ImageCandidate, 0)
	for _, image := range images {
		digest := firstDigest(image.RepoDigests)
		tags := image.RepoTags
		if len(tags) == 0 {
			if digest == "" {
				continue
			}
			tags = []string{digest}
		}
		for _, reference := range tags {
			if strings.TrimSpace(reference) == "" {
				continue
			}
			repository, tag := splitImageReference(reference)
			release, apiLevel := inferAndroidRelease(reference)
			_, alreadyCataloged := knownDigests[digest]
			result = append(result, ImageCandidate{
				Reference:              reference,
				Digest:                 digest,
				Repository:             repository,
				Tag:                    tag,
				Architecture:           image.Architecture,
				OS:                     image.OS,
				SizeBytes:              image.Size,
				CreatedAt:              time.Unix(image.Created, 0).UTC(),
				InferredAndroidRelease: release,
				InferredAPILevel:       apiLevel,
				AlreadyCataloged:       alreadyCataloged,
				Importable: digest != "" && image.Architecture != "" &&
					image.OS == "linux" && release != "",
			})
		}
	}
	sort.Slice(result, func(left, right int) bool {
		return result[left].Reference < result[right].Reference
	})
	writeJSON(writer, http.StatusOK, map[string]any{"candidates": result})
}

const redroidRepository = "redroid/redroid"

// selfBuiltRepository holds the images third_party/redroid/build.sh produces on
// this host - the identity layer and, on top of it, GMS. They are never pulled
// (there is no registry), but the console manages and clears them the same way
// it does an upstream image, so removal has to accept both repositories.
const selfBuiltRepository = "redroid-cloud/redroid"

// removableRepository reports whether a local image may be cleared through the
// API. Anything else on this host - the observability stack, say - belongs to a
// service the Controller does not own, so it stays out of reach.
func removableRepository(repository string) bool {
	return repository == redroidRepository || repository == selfBuiltRepository
}

var dockerTagPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)

func (api *mutationAPI) listRedroidImages(
	writer http.ResponseWriter,
	request *http.Request,
) {
	if api.imageDiscovery == nil || api.imageRegistry == nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_REGISTRY_UNAVAILABLE")
		return
	}
	tags, err := api.imageRegistry.ListTags(
		request.Context(),
		"redroid",
		"redroid",
		100,
	)
	if err != nil {
		api.logger.Error("Redroid registry discovery failed", "error", err)
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_REGISTRY_UNAVAILABLE")
		return
	}
	localImages, err := api.imageDiscovery.ListImages(request.Context(), true)
	if err != nil {
		api.logger.Error("Docker image discovery failed", "error", err)
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE")
		return
	}
	catalog, err := api.repository.Catalog(request.Context())
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	knownDigests := make(map[string]struct{}, len(catalog.Images))
	for _, image := range catalog.Images {
		knownDigests[image.ImageDigest] = struct{}{}
	}
	localByReference := make(map[string]docker.ImageSummary)
	localByDigest := make(map[string]docker.ImageSummary)
	for _, image := range localImages {
		for _, reference := range image.RepoTags {
			localByReference[reference] = image
		}
		for _, digest := range image.RepoDigests {
			localByDigest[digest] = image
		}
	}
	result := make([]RedroidImage, 0)
	for _, tag := range tags {
		if !strings.HasSuffix(tag.Name, "-latest") {
			continue
		}
		reference := redroidRepository + ":" + tag.Name
		release, apiLevel := inferAndroidRelease(reference)
		if release == "" {
			continue
		}
		platform, ok := linuxAMD64Image(tag)
		if !ok || !strings.HasPrefix(platform.Digest, "sha256:") {
			continue
		}
		digest := redroidRepository + "@" + platform.Digest
		localImage, downloaded := localByReference[reference]
		if !downloaded {
			localImage, downloaded = localByDigest[digest]
		}
		architecture := platform.Architecture
		operatingSystem := platform.OS
		sizeBytes := platform.Size
		if sizeBytes == 0 {
			sizeBytes = tag.FullSize
		}
		if downloaded {
			if localDigest := firstDigest(localImage.RepoDigests); localDigest != "" {
				digest = localDigest
			}
			if localImage.Architecture != "" {
				architecture = localImage.Architecture
			}
			if localImage.OS != "" {
				operatingSystem = localImage.OS
			}
			if localImage.Size > 0 {
				sizeBytes = localImage.Size
			}
		}
		downloadStatus := "not_downloaded"
		lastError := ""
		var downloadedBytes, totalBytes, downloadSpeed int64
		if downloaded {
			downloadStatus = "downloaded"
		} else if pull, exists := api.imagePullRecord(reference); exists {
			if pull.Status != "canceled" {
				downloadStatus = pull.Status
			}
			lastError = pull.LastError
			downloadedBytes = pull.DownloadedBytes
			totalBytes = pull.TotalBytes
			downloadSpeed = pull.DownloadSpeedBytesPerSecond
		}
		_, alreadyCataloged := knownDigests[digest]
		result = append(result, RedroidImage{
			Reference:              reference,
			Digest:                 digest,
			Repository:             redroidRepository,
			Tag:                    tag.Name,
			Architecture:           architecture,
			OS:                     operatingSystem,
			SizeBytes:              sizeBytes,
			LastUpdatedAt:          tag.LastUpdated.UTC(),
			InferredAndroidRelease: release,
			InferredAPILevel:       apiLevel,
			DownloadStatus:         downloadStatus,
			AlreadyCataloged:       alreadyCataloged,
			Importable: downloaded && digest != "" &&
				architecture == "amd64" && operatingSystem == "linux",
			DownloadedBytes:             downloadedBytes,
			TotalBytes:                  totalBytes,
			DownloadSpeedBytesPerSecond: downloadSpeed,
			LastError:                   lastError,
		})
	}
	sort.Slice(result, func(left, right int) bool {
		if result[left].InferredAPILevel != result[right].InferredAPILevel {
			return result[left].InferredAPILevel > result[right].InferredAPILevel
		}
		return result[left].Reference < result[right].Reference
	})
	writeJSON(writer, http.StatusOK, map[string]any{"images": result})
}

func linuxAMD64Image(tag dockerhub.Tag) (dockerhub.TagImage, bool) {
	for _, image := range tag.Images {
		if image.Architecture == "amd64" && image.OS == "linux" {
			return image, true
		}
	}
	return dockerhub.TagImage{}, false
}

func (api *mutationAPI) pullRedroidImage(
	writer http.ResponseWriter,
	request *http.Request,
) {
	if api.imagePuller == nil || api.imageDiscovery == nil ||
		api.imageRegistry == nil || api.auditRecorder == nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_PULL_UNAVAILABLE")
		return
	}
	var body struct {
		Reference string `json:"reference"`
	}
	if !decodeRequest(writer, request, &body) {
		return
	}
	reference := strings.TrimSpace(body.Reference)
	repository, tag := splitImageReference(reference)
	if repository != redroidRepository || !dockerTagPattern.MatchString(tag) {
		writeError(writer, http.StatusBadRequest, "INVALID_IMAGE_REFERENCE")
		return
	}
	registryTags, err := api.imageRegistry.ListTags(
		request.Context(),
		"redroid",
		"redroid",
		100,
	)
	if err != nil {
		api.logger.Error("Redroid pull validation failed", "error", err)
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_REGISTRY_UNAVAILABLE")
		return
	}
	found := false
	for _, registryTag := range registryTags {
		if registryTag.Name == tag {
			_, found = linuxAMD64Image(registryTag)
			break
		}
	}
	if !found {
		writeError(writer, http.StatusBadRequest, "IMAGE_TAG_UNAVAILABLE")
		return
	}
	localImages, err := api.imageDiscovery.ListImages(request.Context(), true)
	if err != nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE")
		return
	}
	for _, image := range localImages {
		for _, localReference := range image.RepoTags {
			if localReference == reference {
				writeJSON(writer, http.StatusOK, map[string]any{
					"reference": reference,
					"status":    "downloaded",
				})
				return
			}
		}
	}
	ctx, generation, pull, started := api.beginImagePull(reference)
	if !started {
		writeJSON(writer, http.StatusAccepted, map[string]any{
			"reference": reference,
			"status":    pull.Status,
			"updatedAt": pull.UpdatedAt,
		})
		return
	}
	if err := api.auditRecorder.RecordAuditEvent(
		request.Context(),
		"catalog.image.pull.requested",
		"image",
		reference,
		"accepted",
		map[string]any{"reference": reference, "platform": "linux/amd64"},
		api.now().UTC(),
	); err != nil {
		api.finishImagePull(
			reference,
			generation,
			"failed",
			"无法写入操作日志，镜像下载未启动。",
		)
		api.logger.Error("record image pull audit failed", "error", err)
		writeError(writer, http.StatusInternalServerError, "AUDIT_WRITE_FAILED")
		return
	}
	identity, _ := domain.AuditIdentityFromContext(request.Context())
	go api.runImagePull(ctx, identity, reference, tag, generation)
	writeJSON(writer, http.StatusAccepted, map[string]any{
		"reference": reference,
		"status":    "pulling",
	})
}

func (api *mutationAPI) cancelRedroidImagePull(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body struct {
		Reference string `json:"reference"`
	}
	if !decodeRequest(writer, request, &body) {
		return
	}
	reference := strings.TrimSpace(body.Reference)
	repository, tag := splitImageReference(reference)
	if repository != redroidRepository || !dockerTagPattern.MatchString(tag) {
		writeError(writer, http.StatusBadRequest, "INVALID_IMAGE_REFERENCE")
		return
	}
	if !api.cancelImagePull(reference) {
		writeError(writer, http.StatusConflict, "IMAGE_PULL_NOT_RUNNING")
		return
	}
	writeJSON(writer, http.StatusAccepted, map[string]any{
		"reference": reference,
		"status":    "canceled",
	})
}

// checkProxyProfile probes a network profile's upstream and reports what it
// found. An unreachable upstream is a 200 carrying `reachable: false`, not an
// error status: the console renders the reason next to the button, and a 5xx
// would be indistinguishable from the Controller itself being down.
//
// The body carries the profile's values rather than its id so the console can
// test what is on screen in the create and edit forms, before anything is
// saved. Nothing is written, and the profile model carries no credentials.
func (api *mutationAPI) checkProxyProfile(
	writer http.ResponseWriter,
	request *http.Request,
) {
	if api.proxyChecker == nil {
		writeError(writer, http.StatusServiceUnavailable, "PROXY_CHECK_UNAVAILABLE")
		return
	}
	var body struct {
		Mode string `json:"mode"`
		Host string `json:"host"`
		Port int    `json:"port"`
	}
	if !decodeRequest(writer, request, &body) {
		return
	}
	result, err := api.proxyChecker.Check(request.Context(), proxycheck.Request{
		Mode: strings.TrimSpace(body.Mode),
		Host: strings.TrimSpace(body.Host),
		Port: body.Port,
	})
	if err != nil {
		writeError(writer, http.StatusBadRequest, "INVALID_PROXY_PROFILE")
		return
	}
	// failure and detail are omitted rather than sent empty: failure is a closed
	// enum in the platform's contract, and "" is not one of its values - sending
	// it turns every successful check into a 502 the console reports as
	// "Controller 返回了不符合合同的数据".
	payload := map[string]any{
		"reachable": result.Reachable,
		"latencyMs": result.LatencyMS,
		"target":    result.Target,
		"checkedAt": api.now().UTC(),
	}
	if result.Failure != "" {
		payload["failure"] = result.Failure
	}
	if result.Detail != "" {
		payload["detail"] = result.Detail
	}
	if result.Egress != nil {
		payload["egress"] = result.Egress
	}
	if result.EgressDetail != "" {
		payload["egressDetail"] = result.EgressDetail
	}
	writeJSON(writer, http.StatusOK, payload)
}

func (api *mutationAPI) removeRedroidImage(
	writer http.ResponseWriter,
	request *http.Request,
) {
	if api.imageDiscovery == nil || api.imageRemover == nil || api.auditRecorder == nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_REMOVE_UNAVAILABLE")
		return
	}
	var body struct {
		Reference string `json:"reference"`
	}
	if !decodeRequest(writer, request, &body) {
		return
	}
	reference := strings.TrimSpace(body.Reference)
	repository, tag := splitImageReference(reference)
	if !removableRepository(repository) || !dockerTagPattern.MatchString(tag) {
		writeError(writer, http.StatusBadRequest, "INVALID_IMAGE_REFERENCE")
		return
	}
	localImages, err := api.imageDiscovery.ListImages(request.Context(), true)
	if err != nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE")
		return
	}
	var local *docker.ImageSummary
	for index := range localImages {
		for _, localReference := range localImages[index].RepoTags {
			if localReference == reference {
				local = &localImages[index]
				break
			}
		}
		if local != nil {
			break
		}
	}
	if local == nil {
		writeJSON(writer, http.StatusOK, map[string]any{
			"reference": reference,
			"status":    "removed",
		})
		return
	}
	catalog, err := api.repository.Catalog(request.Context())
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	localDigest := firstDigest(local.RepoDigests)
	if localDigest == "" {
		writeError(writer, http.StatusConflict, "IMAGE_REMOVE_CONFLICT")
		return
	}
	for _, image := range catalog.Images {
		if image.ImageDigest == localDigest {
			api.writeDomainError(writer, domain.ErrImageAlreadyCataloged)
			return
		}
	}
	if err := api.imageRemover.RemoveImage(request.Context(), reference); err != nil {
		api.logger.Error("Docker image removal failed", "reference", reference, "error", err)
		writeError(writer, http.StatusConflict, "IMAGE_REMOVE_CONFLICT")
		return
	}
	if err := api.auditRecorder.RecordAuditEvent(
		request.Context(),
		"catalog.image.local.removed",
		"image",
		reference,
		"succeeded",
		map[string]any{"reference": reference, "digest": localDigest},
		api.now().UTC(),
	); err != nil {
		api.logger.Error("record local image removal audit failed", "error", err)
	}
	writeJSON(writer, http.StatusOK, map[string]any{
		"reference": reference,
		"status":    "removed",
	})
}

func (api *mutationAPI) runImagePull(
	ctx context.Context,
	identity domain.AuditIdentity,
	reference string,
	tag string,
	generation uint64,
) {
	if identity.Actor != "" && identity.Source != "" {
		ctx = domain.WithAuditIdentity(ctx, identity.Actor, identity.Source)
	}
	layers := make(map[string]docker.PullProgress)
	var previousBytes int64
	var previousAt time.Time
	var previousSpeed int64
	onProgress := func(progress docker.PullProgress) {
		key := progress.ID
		if key == "" {
			key = "__overall__"
		}
		if previous, ok := layers[key]; ok {
			if progress.Current == 0 && previous.Current > 0 {
				progress.Current = previous.Current
			}
			if progress.Total == 0 && previous.Total > 0 {
				progress.Total = previous.Total
			}
		}
		layers[key] = progress
		var downloadedBytes, totalBytes int64
		for _, layer := range layers {
			downloadedBytes += layer.Current
			totalBytes += layer.Total
		}
		now := api.now().UTC()
		speed := previousSpeed
		if !previousAt.IsZero() && downloadedBytes > previousBytes {
			elapsed := now.Sub(previousAt).Seconds()
			if elapsed > 0 {
				speed = int64(float64(downloadedBytes-previousBytes) / elapsed)
				previousSpeed = speed
			}
		}
		previousBytes = downloadedBytes
		previousAt = now
		api.updateImagePullProgress(
			reference,
			generation,
			now,
			downloadedBytes,
			totalBytes,
			speed,
		)
	}
	var err error
	if progressor, ok := api.imagePuller.(imagePullProgressor); ok {
		err = progressor.PullImageWithProgress(
			ctx,
			redroidRepository,
			tag,
			"linux/amd64",
			onProgress,
		)
	} else {
		err = api.imagePuller.PullImage(ctx, redroidRepository, tag, "linux/amd64")
	}
	status := "downloaded"
	lastError := ""
	action := "catalog.image.pull.completed"
	result := "succeeded"
	event := map[string]any{"reference": reference, "platform": "linux/amd64"}
	if err != nil {
		if errors.Is(ctx.Err(), context.Canceled) {
			status = "canceled"
			action = "catalog.image.pull.canceled"
			result = "canceled"
		} else {
			status = "failed"
			lastError = err.Error()
			action = "catalog.image.pull.failed"
			result = "failed"
			event["error"] = err.Error()
			api.logger.Error("Docker image pull failed", "reference", reference, "error", err)
		}
	}
	status = api.finishImagePull(reference, generation, status, lastError)
	if status == "canceled" {
		action = "catalog.image.pull.canceled"
		result = "canceled"
		delete(event, "error")
	}
	auditCtx, auditCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer auditCancel()
	if identity.Actor != "" && identity.Source != "" {
		auditCtx = domain.WithAuditIdentity(
			auditCtx,
			identity.Actor,
			identity.Source,
		)
	}
	if auditErr := api.auditRecorder.RecordAuditEvent(
		auditCtx,
		action,
		"image",
		reference,
		result,
		event,
		api.now().UTC(),
	); auditErr != nil {
		api.logger.Error("record image pull result audit failed", "error", auditErr)
	}
}

func (api *mutationAPI) beginImagePull(
	reference string,
) (context.Context, uint64, imagePullRecord, bool) {
	api.imagePullMu.Lock()
	defer api.imagePullMu.Unlock()
	if record, exists := api.imagePulls[reference]; exists && record.Status == "pulling" {
		return nil, record.generation, record, false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	api.imagePullSeq++
	record := imagePullRecord{
		Status:     "pulling",
		UpdatedAt:  api.now().UTC(),
		generation: api.imagePullSeq,
		cancel:     cancel,
	}
	api.imagePulls[reference] = record
	return ctx, record.generation, record, true
}

func (api *mutationAPI) cancelImagePull(reference string) bool {
	api.imagePullMu.Lock()
	record, exists := api.imagePulls[reference]
	if !exists || record.Status != "pulling" || record.cancel == nil {
		api.imagePullMu.Unlock()
		return false
	}
	cancel := record.cancel
	record.Status = "canceled"
	record.LastError = ""
	record.UpdatedAt = api.now().UTC()
	record.cancel = nil
	api.imagePulls[reference] = record
	api.imagePullMu.Unlock()
	cancel()
	return true
}

func (api *mutationAPI) updateImagePullProgress(
	reference string,
	generation uint64,
	updatedAt time.Time,
	downloadedBytes int64,
	totalBytes int64,
	downloadSpeed int64,
) {
	api.imagePullMu.Lock()
	defer api.imagePullMu.Unlock()
	record, exists := api.imagePulls[reference]
	if !exists || record.generation != generation || record.Status != "pulling" {
		return
	}
	record.UpdatedAt = updatedAt
	record.DownloadedBytes = downloadedBytes
	record.TotalBytes = totalBytes
	record.DownloadSpeedBytesPerSecond = downloadSpeed
	api.imagePulls[reference] = record
}

func (api *mutationAPI) finishImagePull(
	reference string,
	generation uint64,
	status string,
	lastError string,
) string {
	api.imagePullMu.Lock()
	record, exists := api.imagePulls[reference]
	if !exists || record.generation != generation {
		api.imagePullMu.Unlock()
		return status
	}
	if record.Status == "canceled" {
		status = "canceled"
	}
	cancel := record.cancel
	record.Status = status
	record.LastError = lastError
	record.UpdatedAt = api.now().UTC()
	record.cancel = nil
	api.imagePulls[reference] = record
	api.imagePullMu.Unlock()
	if cancel != nil {
		cancel()
	}
	return status
}

func (api *mutationAPI) imagePullRecord(reference string) (imagePullRecord, bool) {
	api.imagePullMu.Lock()
	defer api.imagePullMu.Unlock()
	record, exists := api.imagePulls[reference]
	return record, exists
}

func firstDigest(digests []string) string {
	for _, digest := range digests {
		if strings.Contains(digest, "@sha256:") {
			return digest
		}
	}
	return ""
}

func splitImageReference(reference string) (string, string) {
	if reference == "" {
		return "", ""
	}
	if at := strings.Index(reference, "@"); at >= 0 {
		return reference[:at], reference[at+1:]
	}
	separator := strings.LastIndex(reference, ":")
	if separator < strings.LastIndex(reference, "/") {
		return reference, "latest"
	}
	return reference[:separator], reference[separator+1:]
}

func inferAndroidRelease(reference string) (string, int) {
	matches := imageReleasePattern.FindStringSubmatch(reference)
	if len(matches) != 2 {
		return "", 0
	}
	return matches[1], imageAPILevels[matches[1]]
}

func (api *mutationAPI) dashboard(
	writer http.ResponseWriter,
	request *http.Request,
) {
	metrics, err := api.repository.ControlPlaneMetrics(request.Context())
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	usage, err := api.repository.CapacityUsage(request.Context())
	if err != nil {
		api.writeDomainError(writer, err)
		return
	}
	observation := api.observations.Latest()
	controllerStatus := "healthy"
	dockerStatus := "healthy"
	dockerDetail := ""
	if !observation.Available {
		controllerStatus = "degraded"
		dockerStatus = "unavailable"
		dockerDetail = "No successful inventory is available."
	} else if observation.LastError != "" {
		controllerStatus = "degraded"
		dockerStatus = "degraded"
		dockerDetail = observation.LastError
	}
	publicationStatus := "disabled"
	publicationDetail := "Publication is disabled."
	if api.config.PublicationEnabled {
		publicationStatus = "unknown"
		publicationDetail = "Publication is enabled; per-instance readiness is authoritative."
	}
	findings := 0
	if observation.Available {
		findings = len(observation.Report.Findings)
	}
	capacity := api.config.Capacity
	writeJSON(writer, http.StatusOK, map[string]any{
		"generatedAt":     api.now().UTC(),
		"observationOnly": false,
		"version":         api.config.Version,
		"services": map[string]any{
			"controller": map[string]any{"status": controllerStatus},
			"docker": map[string]any{
				"status": dockerStatus,
				"detail": dockerDetail,
			},
			"probeAdb": map[string]any{
				"status": "unknown",
				"detail": "Readiness probes report through instance health.",
			},
			"providerAdb": map[string]any{
				"status": publicationStatus,
				"detail": publicationDetail,
			},
			"xfs": map[string]any{
				"status": "healthy",
				"detail": "Mutation startup project-quota preflight passed.",
			},
		},
		"capacity": map[string]any{
			"cpuMillicores": capacityValue(usage.CPUMillicores, capacity.CPUMillicores, capacity.ReserveCPUMillicores),
			"memoryBytes":   capacityValue(usage.MemoryBytes, capacity.MemoryBytes, capacity.ReserveMemoryBytes),
			"pids":          capacityValue(usage.Pids, capacity.Pids, capacity.ReservePids),
			"diskBytes":     capacityValue(usage.DiskBytes, capacity.DiskBytes, capacity.ReserveDiskBytes),
			"inodes":        capacityValue(usage.Inodes, capacity.Inodes, capacity.ReserveInodes),
		},
		"pools": map[string]any{
			"adbPorts": capacityValue(
				int64(metrics.ActiveADBPorts),
				int64(api.config.ADBPortMax-api.config.ADBPortMin+1),
				0,
			),
			"projectIds": capacityValue(
				int64(metrics.ActiveProjectIDs),
				int64(api.config.ProjectIDMax-api.config.ProjectIDMin+1),
				0,
			),
		},
		"instances":  stringCountMap(metrics.InstancesByState),
		"operations": stringCountMap(metrics.OperationsByStatus),
		"exceptions": map[string]int{
			"findings":          findings,
			"failedOperations":  metrics.OperationsByStatus[domain.OperationFailed],
			"failedQuarantines": metrics.QuarantinesByState[domain.QuarantineFailed],
		},
	})
}

func capacityValue(used, total, reserved int64) map[string]int64 {
	usable := max(int64(0), total-reserved)
	available := max(int64(0), usable-used)
	return map[string]int64{
		"used":      used,
		"total":     total,
		"reserved":  reserved,
		"usable":    usable,
		"available": available,
	}
}

func stringCountMap[K ~string](input map[K]int) map[string]int {
	result := make(map[string]int, len(input))
	for key, value := range input {
		result[string(key)] = value
	}
	return result
}

func (api *mutationAPI) upsertImage(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var entry domain.ImageCatalogEntry
	if !decodeRequest(writer, request, &entry) {
		return
	}
	if entry.ID != request.PathValue("catalogID") {
		writeError(writer, http.StatusBadRequest, "CATALOG_ID_MISMATCH")
		return
	}
	if err := entry.Validate(); err != nil {
		writeError(writer, http.StatusBadRequest, "INVALID_CATALOG_ENTRY")
		return
	}
	if err := api.repository.UpsertImage(
		request.Context(), entry, api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) deleteImage(
	writer http.ResponseWriter,
	request *http.Request,
) {
	id := request.PathValue("catalogID")
	if !domain.ValidIdentifier(id) {
		writeError(writer, http.StatusBadRequest, "INVALID_CATALOG_ENTRY")
		return
	}
	if err := api.repository.DeleteImage(request.Context(), id, api.now().UTC()); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) deleteProxyProfile(
	writer http.ResponseWriter,
	request *http.Request,
) {
	id := request.PathValue("catalogID")
	if !domain.ValidIdentifier(id) {
		writeError(writer, http.StatusBadRequest, "INVALID_CATALOG_ENTRY")
		return
	}
	if err := api.repository.DeleteProxyProfile(
		request.Context(), id, api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) deleteResourceProfile(
	writer http.ResponseWriter,
	request *http.Request,
) {
	id := request.PathValue("catalogID")
	if !domain.ValidIdentifier(id) {
		writeError(writer, http.StatusBadRequest, "INVALID_CATALOG_ENTRY")
		return
	}
	if err := api.repository.DeleteResourceProfile(
		request.Context(), id, api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) upsertResourceProfile(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var profile domain.ResourceProfile
	if !decodeRequest(writer, request, &profile) {
		return
	}
	if profile.ID != request.PathValue("catalogID") {
		writeError(writer, http.StatusBadRequest, "CATALOG_ID_MISMATCH")
		return
	}
	if err := profile.Validate(); err != nil {
		writeError(writer, http.StatusBadRequest, "INVALID_CATALOG_ENTRY")
		return
	}
	if err := api.repository.UpsertResourceProfile(
		request.Context(), profile, api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) upsertProxyProfile(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var profile domain.ProxyProfile
	if !decodeRequest(writer, request, &profile) {
		return
	}
	if profile.ID != request.PathValue("catalogID") {
		writeError(writer, http.StatusBadRequest, "CATALOG_ID_MISMATCH")
		return
	}
	if err := profile.Validate(); err != nil {
		writeError(writer, http.StatusBadRequest, "INVALID_CATALOG_ENTRY")
		return
	}
	if err := api.repository.UpsertProxyProfile(
		request.Context(), profile, api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (api *mutationAPI) upsertDeviceProfile(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var profile domain.DeviceProfile
	if !decodeRequest(writer, request, &profile) {
		return
	}
	if profile.ID != request.PathValue("catalogID") {
		writeError(writer, http.StatusBadRequest, "CATALOG_ID_MISMATCH")
		return
	}
	if err := profile.Validate(); err != nil {
		writeError(writer, http.StatusBadRequest, "INVALID_CATALOG_ENTRY")
		return
	}
	if err := api.repository.UpsertDeviceProfile(
		request.Context(), profile, api.now().UTC(),
	); err != nil {
		api.writeDomainError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func decodeRequest(
	writer http.ResponseWriter,
	request *http.Request,
	target any,
) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		writeError(writer, http.StatusBadRequest, "INVALID_REQUEST")
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(writer, http.StatusBadRequest, "INVALID_REQUEST")
		return false
	}
	return true
}

func (api *mutationAPI) writeDomainError(writer http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, domain.ErrIdempotencyConflict):
		writeError(writer, http.StatusConflict, "IDEMPOTENCY_CONFLICT")
	case errors.Is(err, domain.ErrCapacityExhausted):
		var capacityErr *domain.CapacityExceededError
		if errors.As(err, &capacityErr) {
			writeJSON(writer, http.StatusConflict, map[string]any{
				"error": map[string]any{
					"code":    "CAPACITY_EXHAUSTED",
					"message": http.StatusText(http.StatusConflict),
					"details": map[string]any{
						"resource":  capacityErr.Resource,
						"used":      capacityErr.Used,
						"candidate": capacityErr.Candidate,
						"usable":    capacityErr.Usable,
						"available": max(int64(0), capacityErr.Usable-capacityErr.Used),
					},
				},
			})
			return
		}
		writeError(writer, http.StatusConflict, "CAPACITY_EXHAUSTED")
	case errors.Is(err, domain.ErrConfigurationUnchanged):
		writeError(writer, http.StatusBadRequest, "CONFIGURATION_UNCHANGED")
	case errors.Is(err, domain.ErrQuotaShrinkRejected):
		writeError(writer, http.StatusBadRequest, "QUOTA_SHRINK_REJECTED")
	case errors.Is(err, domain.ErrDeviceProfileIncompatible):
		writeError(writer, http.StatusBadRequest, "DEVICE_PROFILE_INCOMPATIBLE")
	case errors.Is(err, domain.ErrCatalogNotApproved):
		writeError(writer, http.StatusConflict, "CATALOG_NOT_APPROVED")
	case errors.Is(err, domain.ErrCatalogInUse):
		writeError(writer, http.StatusConflict, "CATALOG_IN_USE")
	case errors.Is(err, domain.ErrCatalogNotFound):
		writeError(writer, http.StatusNotFound, "CATALOG_NOT_FOUND")
	case errors.Is(err, domain.ErrImageAlreadyCataloged):
		writeError(writer, http.StatusConflict, "IMAGE_ALREADY_CATALOGED")
	case errors.Is(err, domain.ErrInstanceBusy):
		writeError(writer, http.StatusConflict, "INSTANCE_BUSY")
	case errors.Is(err, domain.ErrCleanupPending):
		writeError(writer, http.StatusConflict, "INSTANCE_CLEANUP_PENDING")
	case errors.Is(err, domain.ErrOperationNotCancelable):
		writeError(writer, http.StatusConflict, "OPERATION_NOT_CANCELABLE")
	case errors.Is(err, domain.ErrInstanceState),
		errors.Is(err, domain.ErrLeaseState),
		errors.Is(err, domain.ErrQuarantineState):
		writeError(writer, http.StatusConflict, "STATE_CONFLICT")
	case errors.Is(err, domain.ErrExecutionSpecNotFound),
		errors.Is(err, domain.ErrLeaseNotFound),
		errors.Is(err, domain.ErrQuarantineNotFound),
		errors.Is(err, domain.ErrNoOperation):
		writeError(writer, http.StatusNotFound, "NOT_FOUND")
	default:
		api.logger.Error("mutation request failed", "error", err)
		writeError(writer, http.StatusInternalServerError, "INTERNAL_ERROR")
	}
}
