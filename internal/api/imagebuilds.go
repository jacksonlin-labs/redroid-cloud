package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/imagebuild"
)

// ImageBuilder builds the identity and GMS images on this host. It is an
// interface so the handler can be exercised without a Docker daemon.
type ImageBuilder interface {
	Build(
		context.Context,
		imagebuild.Options,
		imagebuild.StepFunc,
	) (imagebuild.Result, error)
}

// TranslationDetector reports whether a base image carries NDK translation.
// It is an interface so the handler can be exercised without a Docker daemon.
type TranslationDetector interface {
	HasTranslation(ctx context.Context, image string) (bool, error)
}

// ImageBuild is what the console sees for one build, running or finished.
type ImageBuild struct {
	Tag       string              `json:"tag"`
	Base      string              `json:"base"`
	Version   string              `json:"version"`
	Revision  int                 `json:"revision"`
	WithGMS   bool                `json:"withGms"`
	Status    string              `json:"status"`
	Phase     string              `json:"phase,omitempty"`
	Detail    string              `json:"detail,omitempty"`
	StartedAt time.Time           `json:"startedAt"`
	UpdatedAt time.Time           `json:"updatedAt"`
	LastError string              `json:"lastError,omitempty"`
	Artifacts []ImageBuildProduct `json:"artifacts,omitempty"`
}

// ImageBuildProduct is one image a build left on the host.
//
// Builds do not publish. An image becomes something instances can use only
// when an operator imports it on the local build tab, which gives it an opaque
// catalog id of its own - a rebuild therefore never rewrites an entry that
// instances already reference.
type ImageBuildProduct struct {
	Tag    string `json:"tag"`
	Digest string `json:"digest"`
	HasGMS bool   `json:"hasGms"`
	// GAppsVersion is the MindTheGapps release that went in, and GAppsMatched
	// says whether it targets this image's Android release. A substitute is
	// allowed but never invisible: the console shows it on the build, and this
	// is the only record of which payload an image actually carries.
	GAppsVersion string `json:"gappsVersion,omitempty"`
	GAppsMatched bool   `json:"gappsMatched,omitempty"`
	// GAppsTranslated says the payload is arm64 on an x86_64 image and runs
	// through the image's NDK translation.
	GAppsTranslated bool `json:"gappsTranslated,omitempty"`
}

type imageBuildRecord struct {
	ImageBuild
	generation uint64
	cancel     context.CancelFunc
}

// startImageBuild kicks off a build and answers immediately: a GMS build moves
// about a gigabyte and takes minutes, which is far past any sensible request
// timeout. Progress is read back from GET /catalog/image-builds, the same shape
// the download path uses.
func (api *mutationAPI) startImageBuild(
	writer http.ResponseWriter,
	request *http.Request,
) {
	if api.imageBuilder == nil || api.imageDiscovery == nil ||
		api.auditRecorder == nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_BUILD_UNAVAILABLE")
		return
	}
	var body struct {
		Base        string `json:"base"`
		Version     string `json:"version"`
		Revision    int    `json:"revision"`
		WithGMS     bool   `json:"withGms"`
		GMSFallback bool   `json:"gmsFallback"`
	}
	if !decodeRequest(writer, request, &body) {
		return
	}
	options := imagebuild.Options{
		Base:              strings.TrimSpace(body.Base),
		Version:           strings.TrimSpace(body.Version),
		Revision:          body.Revision,
		WithGMS:           body.WithGMS,
		AcceptNewestGApps: body.GMSFallback,
	}
	// The base has to be an image that is actually here. Building from a digest
	// the host has never pulled fails deep inside the daemon with an error that
	// reads like a network fault.
	local, err := api.localImageByDigest(request.Context(), options.Base)
	if err != nil {
		writeError(writer, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE")
		return
	}
	if local == nil {
		writeError(writer, http.StatusBadRequest, "IMAGE_BASE_NOT_LOCAL")
		return
	}
	// The architecture comes from the image being layered onto, not from the
	// host: it decides both the Magisk applet and the GApps payload, and the
	// base image is the only thing that states it without ambiguity.
	options.Architecture, err = imagebuild.ArchFromImage(local.Architecture)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "IMAGE_BASE_ARCHITECTURE_UNSUPPORTED")
		return
	}
	if options.WithGMS {
		status, code := api.planGApps(request.Context(), &options)
		if code != "" {
			writeError(writer, status, code)
			return
		}
	}
	tag := fmt.Sprintf(
		"%s:%s-identity-r%d",
		imagebuild.Repository, options.Version, options.Revision,
	)
	ctx, generation, existing, started := api.beginImageBuild(tag, options)
	if !started {
		writeJSON(writer, http.StatusAccepted, existing.ImageBuild)
		return
	}
	if err := api.auditRecorder.RecordAuditEvent(
		request.Context(),
		"catalog.image.build.requested",
		"image",
		tag,
		"accepted",
		map[string]any{
			"base": options.Base, "withGms": options.WithGMS,
			"revision": options.Revision, "gmsTranslation": options.Translation,
		},
		api.now().UTC(),
	); err != nil {
		api.finishImageBuild(tag, generation, "failed", "无法写入操作日志，构建未启动。", nil)
		api.logger.Error("record image build audit failed", "error", err)
		writeError(writer, http.StatusInternalServerError, "AUDIT_WRITE_FAILED")
		return
	}
	identity, _ := domain.AuditIdentityFromContext(request.Context())
	go api.runImageBuild(ctx, identity, tag, options, generation)
	writeJSON(writer, http.StatusAccepted, api.imageBuildSnapshot(tag))
}

func (api *mutationAPI) listImageBuilds(
	writer http.ResponseWriter,
	request *http.Request,
) {
	api.imageBuildMu.Lock()
	builds := make([]ImageBuild, 0, len(api.imageBuilds))
	for _, record := range api.imageBuilds {
		builds = append(builds, record.ImageBuild)
	}
	api.imageBuildMu.Unlock()
	sort.Slice(builds, func(left, right int) bool {
		return builds[left].StartedAt.After(builds[right].StartedAt)
	})
	writeJSON(writer, http.StatusOK, map[string]any{"builds": builds})
}

func (api *mutationAPI) cancelImageBuild(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body struct {
		Tag string `json:"tag"`
	}
	if !decodeRequest(writer, request, &body) {
		return
	}
	tag := strings.TrimSpace(body.Tag)
	api.imageBuildMu.Lock()
	record, exists := api.imageBuilds[tag]
	if exists && record.Status == "running" && record.cancel != nil {
		record.cancel()
	}
	api.imageBuildMu.Unlock()
	if !exists || record.Status != "running" {
		writeError(writer, http.StatusConflict, "IMAGE_BUILD_NOT_RUNNING")
		return
	}
	writeJSON(writer, http.StatusAccepted, map[string]any{
		"tag": tag, "status": "canceling",
	})
}

func (api *mutationAPI) runImageBuild(
	ctx context.Context,
	identity domain.AuditIdentity,
	tag string,
	options imagebuild.Options,
	generation uint64,
) {
	if identity.Actor != "" && identity.Source != "" {
		ctx = domain.WithAuditIdentity(ctx, identity.Actor, identity.Source)
	}
	result, buildErr := api.imageBuilder.Build(
		ctx,
		options,
		func(step imagebuild.Step) {
			api.updateImageBuildProgress(tag, generation, step)
		},
	)
	artifacts := make([]imagebuild.Artifact, 0, 2)
	if result.Identity.Tag != "" {
		artifacts = append(artifacts, result.Identity)
	}
	if result.GMS != nil {
		artifacts = append(artifacts, *result.GMS)
	}
	products := make([]ImageBuildProduct, 0, len(artifacts))
	for _, artifact := range artifacts {
		products = append(products, ImageBuildProduct{
			Tag:             artifact.Tag,
			Digest:          artifact.Digest,
			HasGMS:          artifact.HasGMS,
			GAppsVersion:    artifact.GAppsVersion,
			GAppsMatched:    artifact.GAppsMatched,
			GAppsTranslated: artifact.GAppsTranslated,
		})
	}

	status := "succeeded"
	lastError := ""
	action := "catalog.image.build.completed"
	outcome := "succeeded"
	event := map[string]any{"tag": tag, "withGms": options.WithGMS}
	if buildErr != nil {
		if errors.Is(ctx.Err(), context.Canceled) {
			status = "canceled"
			action = "catalog.image.build.canceled"
			outcome = "canceled"
		} else {
			status = "failed"
			lastError = buildErr.Error()
			action = "catalog.image.build.failed"
			outcome = "failed"
			event["error"] = buildErr.Error()
			api.logger.Error("image build failed", "tag", tag, "error", buildErr)
		}
	}
	status = api.finishImageBuild(tag, generation, status, lastError, products)
	if status == "canceled" {
		action = "catalog.image.build.canceled"
		outcome = "canceled"
		delete(event, "error")
	}
	auditCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if identity.Actor != "" && identity.Source != "" {
		auditCtx = domain.WithAuditIdentity(auditCtx, identity.Actor, identity.Source)
	}
	if err := api.auditRecorder.RecordAuditEvent(
		auditCtx, action, "image", tag, outcome, event, api.now().UTC(),
	); err != nil {
		api.logger.Error("record image build result audit failed", "error", err)
	}
}

// localImageByDigest returns the local image the build is asked to start from,
// or nil when the host does not have it.
func (api *mutationAPI) localImageByDigest(
	ctx context.Context,
	reference string,
) (*docker.ImageSummary, error) {
	images, err := api.imageDiscovery.ListImages(ctx, true)
	if err != nil {
		return nil, err
	}
	for index := range images {
		for _, digest := range images[index].RepoDigests {
			if digest == reference {
				return &images[index], nil
			}
		}
	}
	return nil, nil
}

// planGApps decides whether this build can carry GMS, and records on options
// whether the base image translates arm64. It answers an HTTP status and error
// code, or "" when the build may proceed.
//
// Refusing here rather than inside the build keeps the reason on the screen
// that asked for it: by the time the builder runs, the caller is watching a
// progress list and a failure there reads like an outage.
func (api *mutationAPI) planGApps(
	ctx context.Context,
	options *imagebuild.Options,
) (int, string) {
	release, _ := splitAndroidRelease(options.Version)
	translation, err := api.translationNeeded(ctx, options.Base, options.Architecture, release)
	if err != nil {
		api.logger.Error("translation probe failed", "base", options.Base, "error", err)
		return http.StatusServiceUnavailable, "IMAGE_TRANSLATION_PROBE_FAILED"
	}
	options.Translation = translation
	_, err = imagebuild.ResolveGApps(
		options.Architecture, release, translation, options.AcceptNewestGApps,
	)
	switch {
	case err == nil:
		return 0, ""
	case errors.Is(err, imagebuild.ErrGMSPayloadUnpinned):
		return http.StatusBadRequest, "GMS_PAYLOAD_UNPINNED"
	default:
		return http.StatusBadRequest, "GMS_PAYLOAD_UNAVAILABLE"
	}
}

// translationNeeded probes the base only when the answer can change the
// payload: an x86_64 image whose release has no x86_64 payload of its own.
// Anything else skips the probe, so a daemon hiccup cannot break a build that
// never needed it.
func (api *mutationAPI) translationNeeded(
	ctx context.Context,
	base string,
	arch string,
	release string,
) (bool, error) {
	if arch != imagebuild.ArchX8664 || api.translation == nil {
		return false, nil
	}
	for _, payload := range imagebuild.GAppsPayloadsFor(arch) {
		if payload.AndroidRelease == release {
			return false, nil
		}
	}
	return api.translation.HasTranslation(ctx, base)
}

func splitAndroidRelease(version string) (string, bool) {
	major := version
	if index := strings.Index(version, "."); index > 0 {
		major = version[:index]
	}
	return major, major != ""
}

// gappsResolutionView is what one build from one base would get.
type gappsResolutionView struct {
	Base           string `json:"base"`
	Architecture   string `json:"architecture"`
	AndroidRelease string `json:"androidRelease"`
	// Translation is set for x86_64 bases only: whether the image carries
	// libndk_translation.so.
	Translation *bool `json:"translation,omitempty"`
	// Kind is match, translated, substitute, unpinned or none.
	Kind                string `json:"kind"`
	Version             string `json:"version,omitempty"`
	PayloadArchitecture string `json:"payloadArchitecture,omitempty"`
}

var gmsVersionPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]+){0,2}$`)

// listGMSPayloads tells the console what MindTheGapps publishes for each
// architecture, so the build dialog can enable the GMS option, or explain why
// it cannot, without hardcoding the upstream's matrix a second time.
//
// With base and version it also answers what a build from that base would
// actually use. That needs the base image itself - whether it carries NDK
// translation is a fact about its files, not about its tag - so the answer
// comes from here rather than from the matrix.
func (api *mutationAPI) listGMSPayloads(
	writer http.ResponseWriter,
	request *http.Request,
) {
	type payloadView struct {
		AndroidRelease string `json:"androidRelease"`
		Version        string `json:"version"`
		Pinned         bool   `json:"pinned"`
	}
	architectures := map[string][]payloadView{}
	newest := map[string]string{}
	for _, arch := range []string{imagebuild.ArchX8664, imagebuild.ArchARM64} {
		views := make([]payloadView, 0)
		for _, payload := range imagebuild.GAppsPayloadsFor(arch) {
			views = append(views, payloadView{
				AndroidRelease: payload.AndroidRelease,
				Version:        payload.Version,
				Pinned:         payload.Pinned(),
			})
		}
		architectures[arch] = views
		if candidate, ok := imagebuild.NewestGAppsPayload(arch); ok {
			newest[arch] = candidate.Version
		}
	}
	body := map[string]any{
		"architectures": architectures,
		"newest":        newest,
	}
	query := request.URL.Query()
	base := strings.TrimSpace(query.Get("base"))
	version := strings.TrimSpace(query.Get("version"))
	if base != "" || version != "" {
		if !strings.Contains(base, "@sha256:") || !gmsVersionPattern.MatchString(version) {
			writeError(writer, http.StatusBadRequest, "INVALID_REQUEST")
			return
		}
		resolution, status, code := api.gappsResolution(request.Context(), base, version)
		if code != "" {
			writeError(writer, status, code)
			return
		}
		body["resolution"] = resolution
	}
	writeJSON(writer, http.StatusOK, body)
}

func (api *mutationAPI) gappsResolution(
	ctx context.Context,
	base string,
	version string,
) (gappsResolutionView, int, string) {
	if api.imageDiscovery == nil {
		return gappsResolutionView{}, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE"
	}
	local, err := api.localImageByDigest(ctx, base)
	if err != nil {
		return gappsResolutionView{}, http.StatusServiceUnavailable, "IMAGE_DISCOVERY_UNAVAILABLE"
	}
	if local == nil {
		return gappsResolutionView{}, http.StatusBadRequest, "IMAGE_BASE_NOT_LOCAL"
	}
	arch, err := imagebuild.ArchFromImage(local.Architecture)
	if err != nil {
		return gappsResolutionView{}, http.StatusBadRequest, "IMAGE_BASE_ARCHITECTURE_UNSUPPORTED"
	}
	release, _ := splitAndroidRelease(version)
	view := gappsResolutionView{Base: base, Architecture: arch, AndroidRelease: release}
	translation := false
	// Unlike a build, the listing always reports translation for x86_64: it
	// is the one place an operator can see the answer for a given image.
	if arch == imagebuild.ArchX8664 && api.translation != nil {
		translation, err = api.translation.HasTranslation(ctx, base)
		if err != nil {
			api.logger.Error("translation probe failed", "base", base, "error", err)
			return gappsResolutionView{}, http.StatusServiceUnavailable, "IMAGE_TRANSLATION_PROBE_FAILED"
		}
		view.Translation = &translation
	}
	resolved, err := imagebuild.ResolveGApps(arch, release, translation, false)
	switch {
	case err == nil:
		view.Kind = "match"
		if resolved.Translated {
			view.Kind = "translated"
		}
		view.Version = resolved.Payload.Version
		view.PayloadArchitecture = resolved.Architecture
	case errors.Is(err, imagebuild.ErrGMSPayloadUnpinned):
		view.Kind = "unpinned"
		view.PayloadArchitecture = arch
		for _, payload := range imagebuild.GAppsPayloadsFor(arch) {
			if payload.AndroidRelease == release {
				view.Version = payload.Version
			}
		}
	default:
		view.Kind = "none"
		if substitute, err := imagebuild.ResolveGApps(
			arch, release, translation, true,
		); err == nil {
			view.Kind = "substitute"
			view.Version = substitute.Payload.Version
			view.PayloadArchitecture = substitute.Architecture
		}
	}
	return view, 0, ""
}

func (api *mutationAPI) beginImageBuild(
	tag string,
	options imagebuild.Options,
) (context.Context, uint64, imageBuildRecord, bool) {
	api.imageBuildMu.Lock()
	defer api.imageBuildMu.Unlock()
	if record, exists := api.imageBuilds[tag]; exists && record.Status == "running" {
		return nil, record.generation, record, false
	}
	// Generous, and bounded: a GMS build downloads about a gigabyte through a
	// proxy before it starts copying it into an image.
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Minute)
	api.imageBuildSeq++
	now := api.now().UTC()
	record := imageBuildRecord{
		ImageBuild: ImageBuild{
			Tag:       tag,
			Base:      options.Base,
			Version:   options.Version,
			Revision:  options.Revision,
			WithGMS:   options.WithGMS,
			Status:    "running",
			StartedAt: now,
			UpdatedAt: now,
		},
		generation: api.imageBuildSeq,
		cancel:     cancel,
	}
	api.imageBuilds[tag] = record
	return ctx, record.generation, record, true
}

func (api *mutationAPI) updateImageBuildProgress(
	tag string,
	generation uint64,
	step imagebuild.Step,
) {
	api.imageBuildMu.Lock()
	defer api.imageBuildMu.Unlock()
	record, exists := api.imageBuilds[tag]
	if !exists || record.generation != generation || record.Status != "running" {
		return
	}
	record.Phase = step.Phase
	if step.Detail != "" {
		record.Detail = step.Detail
	}
	record.UpdatedAt = api.now().UTC()
	api.imageBuilds[tag] = record
}

func (api *mutationAPI) finishImageBuild(
	tag string,
	generation uint64,
	status string,
	lastError string,
	products []ImageBuildProduct,
) string {
	api.imageBuildMu.Lock()
	defer api.imageBuildMu.Unlock()
	record, exists := api.imageBuilds[tag]
	if !exists || record.generation != generation {
		return status
	}
	record.Status = status
	record.LastError = lastError
	record.Artifacts = products
	record.UpdatedAt = api.now().UTC()
	record.cancel = nil
	api.imageBuilds[tag] = record
	return status
}

func (api *mutationAPI) imageBuildSnapshot(tag string) ImageBuild {
	api.imageBuildMu.Lock()
	defer api.imageBuildMu.Unlock()
	return api.imageBuilds[tag].ImageBuild
}
