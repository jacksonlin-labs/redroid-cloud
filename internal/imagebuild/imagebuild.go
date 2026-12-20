// Package imagebuild builds the identity and GMS images on this host.
//
// It is the console's path to what third_party/redroid/build.sh does by hand,
// and it deliberately shares that script's context: the Dockerfiles and the
// overlay are embedded from the same directory, so both paths produce the same
// image from the same files. What is not shared is everything around the
// build - no shell, no curl, no python3, no docker CLI - because the Controller
// runs sandboxed (ProtectSystem=strict, PrivateTmp) and a build that depended
// on the host's tooling would work until the day that tooling moved.
//
// The two payloads that are downloaded rather than embedded, Magisk's applet
// and MindTheGapps, are pinned by SHA-256. A mismatch fails the build; there is
// no "download it anyway" path, because the whole point of a reproducible image
// is that its contents were decided before the build started.
package imagebuild

import (
	"archive/tar"
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
	redroidimage "github.com/jacksonlin-labs/redroid-cloud/controller/third_party/redroid"
)

// Repository is where every image this package builds is tagged. It is not a
// registry that exists: these images are built where they run.
const Repository = "redroid-cloud/redroid"

var (
	ErrInvalidOptions = errors.New("invalid image build options")
	ErrChecksum       = errors.New("downloaded payload failed its checksum")
)

// Asset is a pinned download: the URL and the SHA-256 its bytes must have.
type Asset struct {
	URL    string
	SHA256 string
}

// Config carries the pinned Magisk applet and, optionally, a GApps payload that
// overrides the published matrix.
type Config struct {
	Magisk Asset
	// GApps forces one payload for every build, whatever the architecture or
	// Android release. It is an escape hatch for a deployment that mirrors the
	// artifacts itself; leaving it empty - the normal case - selects from the
	// per-architecture, per-release table in payloads.go.
	GApps Asset
	// DownloadTimeout bounds one payload fetch. The payloads run from about
	// 200 MB (x86_64) to about 550 MB (recent arm64) and this host reaches
	// GitHub through a proxy, so the default is generous.
	DownloadTimeout time.Duration
}

func DefaultConfig() Config {
	return Config{
		Magisk: Asset{
			URL: "https://github.com/topjohnwu/Magisk/releases/download/v30.7/Magisk-v30.7.apk",
			SHA256: "e0d32d2123532860f97123d927b1bb86c4e08e6fd8a48bfc6b5bee0" +
				"afae9ebd5",
		},
		DownloadTimeout: 30 * time.Minute,
	}
}

// Options describe one build.
type Options struct {
	// Base is the parent image, which must be digest-pinned: a floating tag
	// makes the result unreproducible and, worse, silently different from the
	// image the catalog approved.
	Base string
	// Version is the version segment of the produced tag, e.g. "14.0.0".
	Version string
	// Revision is the build revision; a rebuild of the same version must raise
	// it so the old image stays addressable.
	Revision int
	// WithGMS layers MindTheGapps on top of the identity image, producing a
	// second image. The identity image is produced either way.
	WithGMS bool
	// AcceptNewestGApps allows a build whose Android release has no payload of
	// its own to use the newest one published for this architecture. It exists
	// so the mismatch is somebody's decision rather than a silent default.
	AcceptNewestGApps bool
	// Translation says the base image carries TranslationLibrary, which lets
	// an x86_64 build use the arm64 payload for its own Android release. The
	// caller establishes it with a TranslationDetector; nothing else may.
	Translation bool
	// Architecture selects the Magisk applet and the GApps payload. It comes
	// from the base image, not from the host.
	Architecture string
}

func (options Options) validate() error {
	if !strings.Contains(options.Base, "@sha256:") {
		return fmt.Errorf("%w: base must be digest-pinned", ErrInvalidOptions)
	}
	if !versionPattern.MatchString(options.Version) {
		return fmt.Errorf("%w: version is invalid", ErrInvalidOptions)
	}
	if options.Revision < 1 || options.Revision > 999 {
		return fmt.Errorf("%w: revision is out of range", ErrInvalidOptions)
	}
	switch options.Architecture {
	case ArchX8664, ArchARM64:
	default:
		return fmt.Errorf("%w: architecture is unsupported", ErrInvalidOptions)
	}
	return nil
}

// Artifact is one image the build produced.
type Artifact struct {
	// GAppsVersion is the MindTheGapps release layered into this image, and
	// GAppsMatched says whether it targets this image's Android release. A
	// mismatch is allowed but never invisible. GAppsTranslated says the
	// payload is arm64 on an x86_64 image, running through the image's NDK
	// translation - a match, but one that costs about 0.8 GiB more memory.
	GAppsVersion    string
	GAppsMatched    bool
	GAppsTranslated bool
	Tag             string
	Digest          string
	AndroidRelease  string
	APILevel        int
	HasGMS          bool
}

type Result struct {
	Identity Artifact
	GMS      *Artifact
}

// imageBuilder is the part of the Docker client this package needs.
type imageBuilder interface {
	BuildImage(context.Context, docker.BuildRequest, docker.BuildProgressFunc) error
	InspectImage(context.Context, string) (docker.ImageSummary, error)
	ReadImageFile(ctx context.Context, image string, path string, limit int64) ([]byte, error)
}

// Step reports progress. Phase is a stable token the console maps to copy;
// Detail is the builder's own narration and is only ever shown verbatim.
type Step struct {
	Phase  string
	Detail string
}

const (
	PhaseFetchMagisk   = "fetch_magisk"
	PhaseBuildIdentity = "build_identity"
	PhaseFetchGApps    = "fetch_gapps"
	PhaseBuildGMS      = "build_gms"
)

type StepFunc func(Step)

type Builder struct {
	config Config
	docker imageBuilder
	client *http.Client
	// now stamps every file in a build context. See contextFiles.
	now func() time.Time
	// retryDelays are the pauses before the second and later download
	// attempts; see download.
	retryDelays []time.Duration
	// gralloc is the patch from gralloc-patch.json, loaded once so a broken
	// embed fails at startup rather than in the middle of a build.
	gralloc grallocPatch
}

func NewBuilder(config Config, dockerClient imageBuilder) (*Builder, error) {
	if dockerClient == nil {
		return nil, errors.New("image builder requires a Docker client")
	}
	if config.Magisk.URL == "" || len(config.Magisk.SHA256) != 64 {
		return nil, fmt.Errorf("%w: Magisk must be pinned by SHA-256", ErrInvalidOptions)
	}
	if config.GApps.URL != "" && len(config.GApps.SHA256) != 64 {
		return nil, fmt.Errorf(
			"%w: an overriding GApps payload must be pinned by SHA-256",
			ErrInvalidOptions,
		)
	}
	if config.DownloadTimeout <= 0 {
		config.DownloadTimeout = 30 * time.Minute
	}
	gralloc, err := loadGrallocPatch()
	if err != nil {
		return nil, err
	}
	return &Builder{
		gralloc: gralloc,
		config:  config,
		docker:  dockerClient,
		// ProxyFromEnvironment is the point: this host reaches GitHub only
		// through the proxy in the unit's drop-in.
		client: &http.Client{
			Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
			Timeout:   config.DownloadTimeout,
		},
		now:         time.Now,
		retryDelays: []time.Duration{2 * time.Second, 5 * time.Second},
	}, nil
}

// Build produces the identity image and, when asked, the GMS image on top of
// it. A failure leaves whatever finished before it: the identity image is a
// complete, usable artifact even when the GMS step fails afterwards.
func (builder *Builder) Build(
	ctx context.Context,
	options Options,
	onStep StepFunc,
) (Result, error) {
	if err := options.validate(); err != nil {
		return Result{}, err
	}
	step := func(phase, detail string) {
		if onStep != nil {
			onStep(Step{Phase: phase, Detail: detail})
		}
	}

	step(PhaseFetchMagisk, "拉取 Magisk")
	apk, err := builder.download(ctx, builder.config.Magisk)
	if err != nil {
		return Result{}, err
	}
	defer cleanup(apk)
	applet, err := magiskApplet(apk, options.Architecture)
	if err != nil {
		return Result{}, err
	}

	identityTag := fmt.Sprintf(
		"%s:%s-identity-r%d", Repository, options.Version, options.Revision,
	)
	step(PhaseBuildIdentity, "修补 gralloc.gbm.so")
	gralloc, err := builder.patchedGralloc(ctx, options.Base)
	if err != nil {
		return Result{}, err
	}
	step(PhaseBuildIdentity, "构建 "+identityTag)
	identityContext := tarStream(func(archive *tar.Writer) error {
		writer := builder.contextFiles(archive)
		if err := writer.embedded("Dockerfile"); err != nil {
			return err
		}
		if err := writer.embeddedTree("overlay"); err != nil {
			return err
		}
		if err := writer.file(grallocContextPath, 0o644, gralloc); err != nil {
			return err
		}
		return writer.file("magisk", 0o755, applet)
	})
	defer identityContext.Close()
	err = builder.docker.BuildImage(ctx, docker.BuildRequest{
		Tag:        identityTag,
		Dockerfile: "Dockerfile",
		BuildArgs:  map[string]string{"BASE": options.Base},
		Context:    identityContext,
	}, func(progress docker.BuildStep) {
		if progress.Stream != "" {
			step(PhaseBuildIdentity, progress.Stream)
		}
	})
	if err != nil {
		return Result{}, err
	}
	identity, err := builder.artifact(ctx, identityTag, options.Version, false)
	if err != nil {
		return Result{}, err
	}
	result := Result{Identity: identity}
	if !options.WithGMS {
		return result, nil
	}

	release, _ := releaseOf(options.Version)
	resolution := GAppsResolution{
		Payload:      GAppsPayload{Asset: builder.config.GApps, Version: "配置指定"},
		Architecture: options.Architecture,
		Matched:      true,
	}
	if builder.config.GApps.URL == "" {
		resolution, err = ResolveGApps(
			options.Architecture, release,
			options.Translation, options.AcceptNewestGApps,
		)
		if err != nil {
			return result, err
		}
	}
	payload := resolution.Payload
	fetched := "拉取 MindTheGapps " + payload.Version
	if builder.config.GApps.URL == "" {
		fetched += "-" + payloadArchLabel(resolution.Architecture)
	}
	if resolution.Translated {
		fetched += "（经镜像转译运行）"
	}
	step(PhaseFetchGApps, fetched)
	gapps, err := builder.download(ctx, payload.Asset)
	if err != nil {
		return result, err
	}
	defer cleanup(gapps)
	gmsTag := fmt.Sprintf(
		"%s:%s-identity-gms-r%d", Repository, options.Version, options.Revision,
	)
	step(PhaseBuildGMS, "构建 "+gmsTag)
	gmsContext, err := builder.gmsContext(gapps)
	if err != nil {
		return result, err
	}
	defer gmsContext.Close()
	err = builder.docker.BuildImage(ctx, docker.BuildRequest{
		Tag:        gmsTag,
		Dockerfile: "Dockerfile.gms",
		BuildArgs:  map[string]string{"BASE": identityTag},
		Context:    gmsContext,
	}, func(progress docker.BuildStep) {
		if progress.Stream != "" {
			step(PhaseBuildGMS, progress.Stream)
		}
	})
	if err != nil {
		return result, err
	}
	gms, err := builder.artifact(ctx, gmsTag, options.Version, true)
	if err != nil {
		return result, err
	}
	gms.GAppsVersion = payload.Version
	gms.GAppsMatched = resolution.Matched
	gms.GAppsTranslated = resolution.Translated
	result.GMS = &gms
	return result, nil
}

// payloadArchLabel spells the architecture the way MindTheGapps names its
// repositories (14.0.0-arm64), which is what an operator will search for.
func payloadArchLabel(arch string) string {
	if arch == ArchARM64 {
		return "arm64"
	}
	return arch
}

func (builder *Builder) artifact(
	ctx context.Context,
	tag string,
	version string,
	hasGMS bool,
) (Artifact, error) {
	summary, err := builder.docker.InspectImage(ctx, tag)
	if err != nil {
		return Artifact{}, fmt.Errorf("inspect %s: %w", tag, err)
	}
	digest := ""
	for _, candidate := range summary.RepoDigests {
		if strings.Contains(candidate, "@sha256:") {
			digest = candidate
			break
		}
	}
	if digest == "" {
		// Without a RepoDigest the catalog cannot pin the image, and the
		// Controller creates containers by digest - so a build nobody can
		// reference is a failed build, not a partial success.
		return Artifact{}, fmt.Errorf(
			"%s has no repo digest: this host is not using the containerd image store",
			tag,
		)
	}
	release, apiLevel := releaseOf(version)
	return Artifact{
		Tag:            tag,
		Digest:         digest,
		AndroidRelease: release,
		APILevel:       apiLevel,
		HasGMS:         hasGMS,
	}, nil
}

// download streams a pinned payload to a temp file, verifying as it goes.
// download fetches a pinned payload, retrying what the network got wrong.
//
// The host reaches GitHub through a proxy, and a release asset is a redirect
// to a CDN: one dropped connection there (2026-09-29, EOF on the redirect,
// two seconds into a console build) failed the whole build although the next
// attempt went through. A transport error, a cut-off body, a 5xx or a 429 is
// retried; a 4xx and a checksum mismatch are answers, not accidents, and are
// not.
func (builder *Builder) download(ctx context.Context, asset Asset) (*os.File, error) {
	var last error
	for attempt := 0; ; attempt++ {
		file, retry, err := builder.downloadOnce(ctx, asset)
		if err == nil {
			return file, nil
		}
		last = err
		if !retry || attempt >= len(builder.retryDelays) {
			return nil, last
		}
		select {
		case <-ctx.Done():
			return nil, last
		case <-time.After(builder.retryDelays[attempt]):
		}
	}
}

func (builder *Builder) downloadOnce(
	ctx context.Context,
	asset Asset,
) (*os.File, bool, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, asset.URL, http.NoBody)
	if err != nil {
		return nil, false, fmt.Errorf("build payload request: %w", err)
	}
	response, err := builder.client.Do(request)
	if err != nil {
		return nil, ctx.Err() == nil, fmt.Errorf("fetch %s: %w", asset.URL, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		retry := response.StatusCode >= 500 || response.StatusCode == http.StatusTooManyRequests
		return nil, retry, fmt.Errorf("fetch %s: status %s", asset.URL, response.Status)
	}
	file, err := os.CreateTemp("", "redroid-payload-*")
	if err != nil {
		return nil, false, fmt.Errorf("create payload file: %w", err)
	}
	digest := sha256.New()
	if _, err := io.Copy(io.MultiWriter(file, digest), response.Body); err != nil {
		cleanup(file)
		return nil, ctx.Err() == nil, fmt.Errorf("download %s: %w", asset.URL, err)
	}
	actual := hex.EncodeToString(digest.Sum(nil))
	if actual != asset.SHA256 {
		cleanup(file)
		return nil, false, fmt.Errorf(
			"%w: %s expected %s, got %s",
			ErrChecksum, asset.URL, asset.SHA256, actual,
		)
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		cleanup(file)
		return nil, false, fmt.Errorf("rewind payload file: %w", err)
	}
	return file, false, nil
}

// magiskApplet takes only the magisk binary out of the APK.
//
// The manager APK, magiskinit, magiskboot, magiskpolicy and busybox are all
// part of a root install this deliberately does not do: the one applet needed
// is resetprop, and every extra file would be another thing for an app to find.
func magiskApplet(apk *os.File, architecture string) ([]byte, error) {
	info, err := apk.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat magisk apk: %w", err)
	}
	archive, err := zip.NewReader(apk, info.Size())
	if err != nil {
		return nil, fmt.Errorf("read magisk apk: %w", err)
	}
	name := "lib/" + architecture + "/libmagisk.so"
	for _, entry := range archive.File {
		if entry.Name != name {
			continue
		}
		reader, err := entry.Open()
		if err != nil {
			return nil, fmt.Errorf("open %s: %w", name, err)
		}
		defer reader.Close()
		return io.ReadAll(reader)
	}
	return nil, fmt.Errorf("magisk apk carries no %s", name)
}

// gmsContext streams the GMS build context straight out of the GApps zip.
//
// The payload is about a gigabyte, so it is never held in memory: the tar is
// produced as the daemon reads it. Only system/product and system/system_ext
// are taken - META-INF, the bundled toybox and the installer script are
// recovery scaffolding for flashing a real handset, and none of it has any
// business inside an image. That allowlist is the same one extract-gapps.py
// applies.
func (builder *Builder) gmsContext(gapps *os.File) (io.ReadCloser, error) {
	info, err := gapps.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat gapps zip: %w", err)
	}
	archive, err := zip.NewReader(gapps, info.Size())
	if err != nil {
		return nil, fmt.Errorf("read gapps zip: %w", err)
	}
	wanted := []string{"system/product/", "system/system_ext/"}
	payload := make([]*zip.File, 0, len(archive.File))
	for _, entry := range archive.File {
		for _, prefix := range wanted {
			if strings.HasPrefix(entry.Name, prefix) {
				payload = append(payload, entry)
				break
			}
		}
	}
	if len(payload) == 0 {
		return nil, errors.New("gapps zip carries no system/product or system/system_ext")
	}
	return tarStream(func(archive *tar.Writer) error {
		writer := builder.contextFiles(archive)
		if err := writer.embedded("Dockerfile.gms"); err != nil {
			return err
		}
		if err := writer.embeddedTree("gms"); err != nil {
			return err
		}
		for _, entry := range payload {
			if strings.HasSuffix(entry.Name, "/") {
				continue
			}
			reader, err := entry.Open()
			if err != nil {
				return fmt.Errorf("open %s: %w", entry.Name, err)
			}
			header := writer.header(
				"gapps/"+entry.Name, 0o644, int64(entry.UncompressedSize64),
			)
			if err := archive.WriteHeader(header); err != nil {
				reader.Close()
				return err
			}
			if _, err := io.Copy(archive, reader); err != nil {
				reader.Close()
				return fmt.Errorf("copy %s: %w", entry.Name, err)
			}
			reader.Close()
		}
		return nil
	}), nil
}

// tarStream turns a writer function into a readable tar, so a context larger
// than memory can be produced while the daemon consumes it.
func tarStream(write func(*tar.Writer) error) io.ReadCloser {
	reader, writer := io.Pipe()
	go func() {
		archive := tar.NewWriter(writer)
		if err := write(archive); err != nil {
			archive.Close()
			writer.CloseWithError(err)
			return
		}
		if err := archive.Close(); err != nil {
			writer.CloseWithError(err)
			return
		}
		writer.Close()
	}()
	return reader
}

// contextWriter writes files into a build context, all stamped with one time.
//
// The stamp is not cosmetic. COPY keeps a file's mtime, and a tar header
// without ModTime means 1970-01-01. Android derives a system package's
// timestamps from its APK's mtime, and on an image whose GmsCore.apk said 1970
// GmsCore never finished starting: "Computing pending module set with APKs:
// []", an ANR every ~20 s, and Play Store killed along with it - on every
// console build, while build.sh (whose extraction leaves the time of the
// build) produced working images from the byte-identical payload. 13章 8.2.
type contextWriter struct {
	archive *tar.Writer
	modTime time.Time
}

func (builder *Builder) contextFiles(archive *tar.Writer) contextWriter {
	return contextWriter{archive: archive, modTime: builder.now().UTC().Truncate(time.Second)}
}

func (writer contextWriter) header(name string, mode, size int64) *tar.Header {
	return &tar.Header{
		Name:     name,
		Mode:     mode,
		Size:     size,
		ModTime:  writer.modTime,
		Typeflag: tar.TypeReg,
	}
}

// embedded copies one embedded file into the context.
//
// embed.FS reports every file as read-only and drops the executable bit, so
// modes are set here rather than inherited. Being explicit is the better
// arrangement anyway: build.sh relies on git carrying the bit on the script,
// which is one `core.fileMode` away from silently producing an image whose
// identity hook never runs.
func (writer contextWriter) embedded(name string) error {
	content, err := redroidimage.Context.ReadFile(name)
	if err != nil {
		return fmt.Errorf("read embedded %s: %w", name, err)
	}
	return writer.file(name, modeFor(name), content)
}

func (writer contextWriter) embeddedTree(root string) error {
	return fs.WalkDir(
		redroidimage.Context,
		root,
		func(name string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() {
				return nil
			}
			return writer.embedded(name)
		},
	)
}

func modeFor(name string) int64 {
	if path.Ext(name) == ".sh" {
		return 0o755
	}
	return 0o644
}

func (writer contextWriter) file(name string, mode int64, content []byte) error {
	if err := writer.archive.WriteHeader(
		writer.header(name, mode, int64(len(content))),
	); err != nil {
		return fmt.Errorf("write tar header %s: %w", name, err)
	}
	if _, err := writer.archive.Write(content); err != nil {
		return fmt.Errorf("write tar body %s: %w", name, err)
	}
	return nil
}

func cleanup(file *os.File) {
	name := file.Name()
	file.Close()
	_ = os.Remove(name)
}

var imageAPILevels = map[string]int{
	"8": 27, "9": 28, "10": 29, "11": 30, "12": 31,
	"13": 33, "14": 34, "15": 35, "16": 36,
}

func releaseOf(version string) (string, int) {
	major := version
	if index := strings.Index(version, "."); index > 0 {
		major = version[:index]
	}
	return major, imageAPILevels[major]
}

// versionPattern keeps the version segment to digits and dots, so nothing can
// smuggle a second reference or a flag into the tag the build is given.
var versionPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]+){0,2}$`)
