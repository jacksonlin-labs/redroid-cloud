package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/imagebuild"
)

type fakeImageBuilder struct {
	options chan imagebuild.Options
	result  imagebuild.Result
	err     error
}

func (fake *fakeImageBuilder) Build(
	_ context.Context,
	options imagebuild.Options,
	onStep imagebuild.StepFunc,
) (imagebuild.Result, error) {
	if fake.options != nil {
		fake.options <- options
	}
	if onStep != nil {
		onStep(imagebuild.Step{
			Phase:  imagebuild.PhaseBuildIdentity,
			Detail: "Step 1/5 : ARG BASE",
		})
	}
	return fake.result, fake.err
}

const testBaseDigest = "redroid/redroid@sha256:" +
	"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

func imageBuildHandler(
	t *testing.T,
	builder ImageBuilder,
	repository MutationRepository,
	discovery ImageDiscovery,
) http.Handler {
	t.Helper()
	return imageBuildHandlerWith(t, builder, repository, discovery, nil)
}

// fakeTranslation answers per digest and counts probes. A nil map entry means
// the image has no translation library.
type fakeTranslation struct {
	images map[string]bool
	err    error
	calls  atomic.Int32
}

func (fake *fakeTranslation) HasTranslation(
	_ context.Context,
	image string,
) (bool, error) {
	fake.calls.Add(1)
	return fake.images[image], fake.err
}

func imageBuildHandlerWith(
	t *testing.T,
	builder ImageBuilder,
	repository MutationRepository,
	discovery ImageDiscovery,
	translation TranslationDetector,
) http.Handler {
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
			Provisioner:    &fakeProvisionService{},
			Lifecycle:      &fakeLifecycleScheduler{},
			Reconfigurer:   &fakeReconfigurer{},
			Repository:     repository,
			ImageDiscovery: discovery,
			ImageBuilder:   builder,
			Translation:    translation,
			AuditRecorder:  fakeAuditRecorder{events: make(chan recordedAuditEvent, 8)},
		},
	)
	if err != nil {
		t.Fatalf("NewHandlerWithMutations() error = %v", err)
	}
	return handler
}

func localBase() fakeImageDiscovery {
	return localBaseOn("amd64")
}

func localBaseOn(architecture string) fakeImageDiscovery {
	return fakeImageDiscovery{images: []docker.ImageSummary{{
		RepoTags:     []string{"redroid/redroid:14.0.0-latest"},
		RepoDigests:  []string{testBaseDigest},
		Architecture: architecture,
	}}}
}

// Building from a digest this host has never pulled fails deep inside the
// daemon with something that reads like a network fault, so it is refused up
// front.
func TestStartImageBuildRefusesABaseThatIsNotOnThisHost(t *testing.T) {
	handler := imageBuildHandler(
		t,
		&fakeImageBuilder{},
		&fakeMutationRepository{},
		fakeImageDiscovery{},
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"14.0.0","revision":2}`,
	))
	if response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "IMAGE_BASE_NOT_LOCAL") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

// A build leaves images on the host and nothing else: publishing is an
// operator's import, which gives the entry an opaque id of its own. Android 13
// on purpose - it has an x86_64 payload, so the matrix is not what is tested.
func TestStartImageBuildDoesNotTouchTheCatalog(t *testing.T) {
	options := make(chan imagebuild.Options, 1)
	repository := &recordingCatalogRepository{}
	builder := &fakeImageBuilder{
		options: options,
		result: imagebuild.Result{
			Identity: imagebuild.Artifact{
				Tag:            "redroid-cloud/redroid:13.0.0-identity-r2",
				Digest:         "redroid-cloud/redroid@sha256:" + strings.Repeat("b", 64),
				AndroidRelease: "13",
				APILevel:       33,
			},
			GMS: &imagebuild.Artifact{
				Tag:            "redroid-cloud/redroid:13.0.0-identity-gms-r2",
				Digest:         "redroid-cloud/redroid@sha256:" + strings.Repeat("c", 64),
				AndroidRelease: "13",
				APILevel:       33,
				HasGMS:         true,
			},
		},
	}
	handler := imageBuildHandler(t, builder, repository, localBase())

	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"13.0.0","revision":2,"withGms":true}`,
	))
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := <-options; got.Base != testBaseDigest || got.Version != "13.0.0" ||
		got.Revision != 2 || !got.WithGMS || got.Architecture != "x86_64" {
		t.Fatalf("options = %#v", got)
	}

	build := waitForBuild(t, handler, "succeeded")
	if len(build.Artifacts) != 2 || build.Artifacts[1].Tag !=
		"redroid-cloud/redroid:13.0.0-identity-gms-r2" || !build.Artifacts[1].HasGMS {
		t.Fatalf("artifacts = %#v", build.Artifacts)
	}
	if len(repository.upserts) != 0 {
		t.Fatalf("a build wrote the catalog: %#v", repository.upserts)
	}
}

func TestStartImageBuildRefusesASecondRunOfTheSameTag(t *testing.T) {
	release := make(chan struct{})
	started := make(chan struct{})
	builder := &blockingImageBuilder{release: release, started: started}
	handler := imageBuildHandler(t, builder, &recordingCatalogRepository{}, localBase())
	body := `{"base":"` + testBaseDigest + `","version":"14.0.0","revision":2}`

	first := httptest.NewRecorder()
	handler.ServeHTTP(first, authorizedRequest(
		http.MethodPost, "/api/v1/catalog/image-builds", body,
	))
	if first.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", first.Code, first.Body.String())
	}
	// The build runs in a goroutine, so the second request is only a collision
	// once the first one is actually inside Build.
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("the first build never started")
	}
	second := httptest.NewRecorder()
	handler.ServeHTTP(second, authorizedRequest(
		http.MethodPost, "/api/v1/catalog/image-builds", body,
	))
	if second.Code != http.StatusAccepted ||
		!strings.Contains(second.Body.String(), `"status":"running"`) {
		t.Fatalf("status=%d body=%s", second.Code, second.Body.String())
	}
	if builder.calls.Load() != 1 {
		t.Fatalf("the same tag was built %d times", builder.calls.Load())
	}
	close(release)
}

// The architecture decides both the Magisk applet and the GApps payload, and it
// comes from the image being layered onto - not from the host, and not from a
// constant.
func TestStartImageBuildTakesTheArchitectureFromTheBaseImage(t *testing.T) {
	for _, testCase := range []struct {
		image string
		want  string
	}{
		{image: "amd64", want: imagebuild.ArchX8664},
		{image: "arm64", want: imagebuild.ArchARM64},
	} {
		options := make(chan imagebuild.Options, 1)
		handler := imageBuildHandler(
			t,
			&fakeImageBuilder{options: options},
			&recordingCatalogRepository{},
			localBaseOn(testCase.image),
		)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, authorizedRequest(
			http.MethodPost,
			"/api/v1/catalog/image-builds",
			`{"base":"`+testBaseDigest+`","version":"13.0.0","revision":1}`,
		))
		if response.Code != http.StatusAccepted {
			t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
		}
		if got := <-options; got.Architecture != testCase.want {
			t.Fatalf("%s base produced architecture %q", testCase.image, got.Architecture)
		}
	}
}

// MindTheGapps stopped publishing x86_64 at 13.0.0. Layering it onto Android 16
// produces an image that boots and looks right, so the refusal has to happen on
// the screen that asked for it rather than deep inside the build.
func TestStartImageBuildRefusesGMSWithNoPayloadForThatRelease(t *testing.T) {
	handler := imageBuildHandler(
		t,
		&fakeImageBuilder{},
		&recordingCatalogRepository{},
		localBase(),
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"16.0.0","revision":1,"withGms":true}`,
	))
	if response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "GMS_PAYLOAD_UNAVAILABLE") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

// ...but an operator who says so explicitly gets the substitute.
func TestStartImageBuildAcceptsTheNewestPayloadWhenAsked(t *testing.T) {
	options := make(chan imagebuild.Options, 1)
	handler := imageBuildHandler(
		t,
		&fakeImageBuilder{options: options},
		&recordingCatalogRepository{},
		localBase(),
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"16.0.0","revision":1,`+
			`"withGms":true,"gmsFallback":true}`,
	))
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := <-options; !got.AcceptNewestGApps {
		t.Fatalf("the fallback was not passed through: %#v", got)
	}
}

// The console needs the upstream matrix to decide whether to offer GMS at all,
// and hardcoding it in the web app would be a second copy to drift.
func TestListGMSPayloadsReportsBothArchitectures(t *testing.T) {
	handler := imageBuildHandler(
		t,
		&fakeImageBuilder{},
		&recordingCatalogRepository{},
		localBase(),
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodGet, "/api/v1/catalog/gms-payloads", "",
	))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var payload struct {
		Architectures map[string][]struct {
			AndroidRelease string `json:"androidRelease"`
			Version        string `json:"version"`
			Pinned         bool   `json:"pinned"`
		} `json:"architectures"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	x86 := payload.Architectures[imagebuild.ArchX8664]
	arm := payload.Architectures[imagebuild.ArchARM64]
	if len(x86) == 0 || len(arm) <= len(x86) {
		t.Fatalf("payload matrix looks wrong: x86=%#v arm=%#v", x86, arm)
	}
	for _, entry := range x86 {
		if entry.AndroidRelease == "14" {
			t.Fatal("x86_64 has no Android 14 payload upstream")
		}
	}
}

// x86_64 Android 14 on an image that carries libndk_translation.so is a
// matched build with the arm64 payload - no fallback consent involved.
func TestStartImageBuildUsesTranslationForAndroid14(t *testing.T) {
	options := make(chan imagebuild.Options, 1)
	translation := &fakeTranslation{images: map[string]bool{testBaseDigest: true}}
	handler := imageBuildHandlerWith(
		t,
		&fakeImageBuilder{options: options},
		&recordingCatalogRepository{},
		localBase(),
		translation,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"14.0.0","revision":1,"withGms":true}`,
	))
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := <-options; !got.Translation || got.AcceptNewestGApps {
		t.Fatalf("options = %#v", got)
	}
}

// reDroid 15/16 advertise a native bridge they do not ship. Only the probe
// counts, and without the library the old refusal stands.
func TestStartImageBuildWithoutTranslationStillRefusesAndroid14(t *testing.T) {
	translation := &fakeTranslation{images: map[string]bool{}}
	handler := imageBuildHandlerWith(
		t,
		&fakeImageBuilder{},
		&recordingCatalogRepository{},
		localBase(),
		translation,
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"14.0.0","revision":1,"withGms":true}`,
	))
	if response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "GMS_PAYLOAD_UNAVAILABLE") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

// A release with its own x86_64 payload, and any arm64 base, never needs the
// probe - so a broken probe cannot break those builds.
func TestStartImageBuildOnlyProbesWhenItMatters(t *testing.T) {
	for _, testCase := range []struct{ arch, version string }{
		{"amd64", "13.0.0"},
		{"arm64", "14.0.0"},
	} {
		translation := &fakeTranslation{err: errors.New("daemon down")}
		options := make(chan imagebuild.Options, 1)
		handler := imageBuildHandlerWith(
			t,
			&fakeImageBuilder{options: options},
			&recordingCatalogRepository{},
			localBaseOn(testCase.arch),
			translation,
		)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, authorizedRequest(
			http.MethodPost,
			"/api/v1/catalog/image-builds",
			`{"base":"`+testBaseDigest+`","version":"`+testCase.version+
				`","revision":1,"withGms":true}`,
		))
		if response.Code != http.StatusAccepted {
			t.Fatalf("%v: status=%d body=%s", testCase, response.Code, response.Body.String())
		}
		<-options
		if translation.calls.Load() != 0 {
			t.Fatalf("%v: probed %d times", testCase, translation.calls.Load())
		}
	}
}

func TestStartImageBuildReportsAFailedProbe(t *testing.T) {
	handler := imageBuildHandlerWith(
		t,
		&fakeImageBuilder{},
		&recordingCatalogRepository{},
		localBase(),
		&fakeTranslation{err: errors.New("daemon down")},
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"14.0.0","revision":1,"withGms":true}`,
	))
	if response.Code != http.StatusServiceUnavailable ||
		!strings.Contains(response.Body.String(), "IMAGE_TRANSLATION_PROBE_FAILED") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

// The translated flag reaches the product the console reads back.
func TestStartImageBuildRecordsATranslatedPayload(t *testing.T) {
	builder := &fakeImageBuilder{result: imagebuild.Result{
		Identity: imagebuild.Artifact{
			Tag:            "redroid-cloud/redroid:14.0.0-identity-r5",
			Digest:         "redroid-cloud/redroid@sha256:" + strings.Repeat("b", 64),
			AndroidRelease: "14", APILevel: 34,
		},
		GMS: &imagebuild.Artifact{
			Tag:            "redroid-cloud/redroid:14.0.0-identity-gms-r5",
			Digest:         "redroid-cloud/redroid@sha256:" + strings.Repeat("c", 64),
			AndroidRelease: "14", APILevel: 34, HasGMS: true,
			GAppsVersion: "14.0.0", GAppsMatched: true, GAppsTranslated: true,
		},
	}}
	handler := imageBuildHandlerWith(
		t, builder, &recordingCatalogRepository{}, localBase(),
		&fakeTranslation{images: map[string]bool{testBaseDigest: true}},
	)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodPost,
		"/api/v1/catalog/image-builds",
		`{"base":"`+testBaseDigest+`","version":"14.0.0","revision":5,"withGms":true}`,
	))
	if response.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	build := waitForBuild(t, handler, "succeeded")
	if len(build.Artifacts) != 2 {
		t.Fatalf("artifacts = %#v", build.Artifacts)
	}
	gms := build.Artifacts[1]
	if gms.GAppsVersion != "14.0.0" || !gms.GAppsMatched || !gms.GAppsTranslated {
		t.Fatalf("gms product = %#v", gms)
	}
	if build.Artifacts[0].GAppsTranslated {
		t.Fatalf("identity product = %#v", build.Artifacts[0])
	}
}

type resolutionBody struct {
	Resolution *struct {
		Architecture        string `json:"architecture"`
		AndroidRelease      string `json:"androidRelease"`
		Translation         *bool  `json:"translation"`
		Kind                string `json:"kind"`
		Version             string `json:"version"`
		PayloadArchitecture string `json:"payloadArchitecture"`
	} `json:"resolution"`
}

func getResolution(
	t *testing.T,
	handler http.Handler,
	query string,
) (*httptest.ResponseRecorder, resolutionBody) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, authorizedRequest(
		http.MethodGet, "/api/v1/catalog/gms-payloads?"+query, "",
	))
	var body resolutionBody
	_ = json.Unmarshal(response.Body.Bytes(), &body)
	return response, body
}

// The build dialog asks for one base and gets the answer the build would get.
func TestListGMSPayloadsResolvesOneBase(t *testing.T) {
	query := "base=" + testBaseDigest + "&version="
	for _, testCase := range []struct {
		name        string
		arch        string
		translates  bool
		version     string
		kind        string
		payload     string
		payloadArch string
		translation string // "" means absent
	}{
		{"14 with translation", "amd64", true, "14.0.0", "translated", "14.0.0", imagebuild.ArchARM64, "true"},
		{"16 without translation", "amd64", false, "16.0.0", "substitute", "13.0.0", imagebuild.ArchX8664, "false"},
		{"13 native", "amd64", true, "13.0.0", "match", "13.0.0", imagebuild.ArchX8664, "true"},
		{"arm64 native", "arm64", false, "16.0.0", "match", "16.0.0", imagebuild.ArchARM64, ""},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			translation := &fakeTranslation{
				images: map[string]bool{testBaseDigest: testCase.translates},
			}
			handler := imageBuildHandlerWith(
				t, &fakeImageBuilder{}, &recordingCatalogRepository{},
				localBaseOn(testCase.arch), translation,
			)
			response, body := getResolution(t, handler, query+testCase.version)
			if response.Code != http.StatusOK || body.Resolution == nil {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
			got := body.Resolution
			if got.Kind != testCase.kind || got.Version != testCase.payload ||
				got.PayloadArchitecture != testCase.payloadArch {
				t.Fatalf("resolution = %s", response.Body.String())
			}
			switch testCase.translation {
			case "":
				if got.Translation != nil || translation.calls.Load() != 0 {
					t.Fatalf("an arm64 base was probed: %s", response.Body.String())
				}
			default:
				if got.Translation == nil ||
					*got.Translation != (testCase.translation == "true") {
					t.Fatalf("translation = %s", response.Body.String())
				}
			}
		})
	}
}

func TestListGMSPayloadsRejectsABadResolutionQuery(t *testing.T) {
	handler := imageBuildHandlerWith(
		t, &fakeImageBuilder{}, &recordingCatalogRepository{},
		localBase(), &fakeTranslation{},
	)
	for _, query := range []string{
		"base=" + testBaseDigest,
		"version=14.0.0",
		"base=redroid/redroid:14.0.0-latest&version=14.0.0",
		"base=" + testBaseDigest + "&version=14;rm",
	} {
		response, _ := getResolution(t, handler, query)
		if response.Code != http.StatusBadRequest {
			t.Fatalf("%s: status=%d", query, response.Code)
		}
	}
	other := "redroid/redroid@sha256:" + strings.Repeat("f", 64)
	response, _ := getResolution(t, handler, "base="+other+"&version=14.0.0")
	if response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "IMAGE_BASE_NOT_LOCAL") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

func waitForBuild(t *testing.T, handler http.Handler, status string) ImageBuild {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, authorizedRequest(
			http.MethodGet, "/api/v1/catalog/image-builds", "",
		))
		var payload struct {
			Builds []ImageBuild `json:"builds"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
			t.Fatalf("decode builds: %v", err)
		}
		if len(payload.Builds) > 0 && payload.Builds[0].Status == status {
			return payload.Builds[0]
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("no build reached %q", status)
	return ImageBuild{}
}

type recordingCatalogRepository struct {
	fakeMutationRepository
	existing  []domain.ImageCatalogEntry
	upserts   []domain.ImageCatalogEntry
	upsertErr error
}

func (repository *recordingCatalogRepository) Catalog(
	context.Context,
) (domain.CatalogSnapshot, error) {
	return domain.CatalogSnapshot{Images: repository.existing}, nil
}

func (repository *recordingCatalogRepository) UpsertImage(
	_ context.Context,
	entry domain.ImageCatalogEntry,
	_ time.Time,
) error {
	if repository.upsertErr != nil {
		return repository.upsertErr
	}
	repository.upserts = append(repository.upserts, entry)
	return nil
}

// blockingImageBuilder holds the build open so a second request has something
// to collide with.
type blockingImageBuilder struct {
	calls   atomic.Int64
	started chan struct{}
	release chan struct{}
}

func (builder *blockingImageBuilder) Build(
	ctx context.Context,
	_ imagebuild.Options,
	_ imagebuild.StepFunc,
) (imagebuild.Result, error) {
	if builder.calls.Add(1) == 1 && builder.started != nil {
		close(builder.started)
	}
	select {
	case <-builder.release:
	case <-ctx.Done():
	}
	return imagebuild.Result{}, errors.New("released")
}
