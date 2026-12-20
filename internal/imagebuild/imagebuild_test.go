package imagebuild

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
)

type recordedBuild struct {
	request docker.BuildRequest
	entries map[string]tarEntry
}

type tarEntry struct {
	mode    int64
	modTime time.Time
	body    string
}

type fakeDocker struct {
	builds  []recordedBuild
	digests map[string]string
	failOn  string
	// gralloc is what ReadImageFile returns; nil means the test library.
	gralloc []byte
	reads   []string
}

func (fake *fakeDocker) ReadImageFile(
	_ context.Context,
	image string,
	path string,
	_ int64,
) ([]byte, error) {
	fake.reads = append(fake.reads, image+" "+path)
	if fake.gralloc != nil {
		return fake.gralloc, nil
	}
	return testGrallocInput, nil
}

func (fake *fakeDocker) BuildImage(
	_ context.Context,
	request docker.BuildRequest,
	onProgress docker.BuildProgressFunc,
) error {
	entries := map[string]tarEntry{}
	reader := tar.NewReader(request.Context)
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		body, err := io.ReadAll(reader)
		if err != nil {
			return err
		}
		entries[header.Name] = tarEntry{
			mode: header.Mode, modTime: header.ModTime, body: string(body),
		}
	}
	fake.builds = append(fake.builds, recordedBuild{request: request, entries: entries})
	if onProgress != nil {
		onProgress(docker.BuildStep{Stream: "Step 1/5 : ARG BASE"})
	}
	if fake.failOn != "" && strings.Contains(request.Tag, fake.failOn) {
		return errors.New("build refused")
	}
	return nil
}

func (fake *fakeDocker) InspectImage(
	_ context.Context,
	reference string,
) (docker.ImageSummary, error) {
	digest, ok := fake.digests[reference]
	if !ok {
		return docker.ImageSummary{}, nil
	}
	return docker.ImageSummary{RepoDigests: []string{digest}}, nil
}

// magiskAPK builds a stand-in for the Magisk release: a zip carrying the applet
// under the per-architecture path the real one uses.
func magiskAPK(t *testing.T, applet string) ([]byte, string) {
	t.Helper()
	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	for _, arch := range []string{"x86_64", "arm64-v8a"} {
		writer, err := archive.Create("lib/" + arch + "/libmagisk.so")
		if err != nil {
			t.Fatalf("Create() error = %v", err)
		}
		if _, err := io.WriteString(writer, applet+"-"+arch); err != nil {
			t.Fatalf("WriteString() error = %v", err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	return buffer.Bytes(), checksum(buffer.Bytes())
}

func gappsZIP(t *testing.T, extra ...string) ([]byte, string) {
	t.Helper()
	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	names := append([]string{
		"system/product/app/Phonesky/Phonesky.apk",
		"system/system_ext/priv-app/GmsCore/GmsCore.apk",
	}, extra...)
	for _, name := range names {
		writer, err := archive.Create(name)
		if err != nil {
			t.Fatalf("Create() error = %v", err)
		}
		if _, err := io.WriteString(writer, "payload:"+name); err != nil {
			t.Fatalf("WriteString() error = %v", err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	return buffer.Bytes(), checksum(buffer.Bytes())
}

func checksum(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

func payloadServer(t *testing.T, files map[string][]byte) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(
		func(writer http.ResponseWriter, request *http.Request) {
			content, ok := files[request.URL.Path]
			if !ok {
				writer.WriteHeader(http.StatusNotFound)
				return
			}
			_, _ = writer.Write(content)
		},
	))
	t.Cleanup(server.Close)
	return server
}

func TestBuildProducesBothImagesFromOneRun(t *testing.T) {
	apk, apkSum := magiskAPK(t, "applet")
	gapps, gappsSum := gappsZIP(t,
		// Recovery scaffolding that must not reach the image.
		"META-INF/com/google/android/update-binary",
		"installer.sh",
	)
	server := payloadServer(t, map[string][]byte{
		"/magisk.apk": apk,
		"/gapps.zip":  gapps,
	})
	fake := &fakeDocker{digests: map[string]string{
		"redroid-cloud/redroid:14.0.0-identity-r2":     "redroid-cloud/redroid@sha256:" + strings.Repeat("a", 64),
		"redroid-cloud/redroid:14.0.0-identity-gms-r2": "redroid-cloud/redroid@sha256:" + strings.Repeat("b", 64),
	}}
	builder := newTestBuilder(t, server, apkSum, gappsSum, fake)

	result, err := builder.Build(context.Background(), Options{
		Base:         "redroid/redroid@sha256:" + strings.Repeat("c", 64),
		Version:      "14.0.0",
		Revision:     2,
		WithGMS:      true,
		Architecture: "x86_64",
	}, nil)
	if err != nil {
		t.Fatalf("Build() error = %v", err)
	}
	if result.Identity.Tag != "redroid-cloud/redroid:14.0.0-identity-r2" ||
		result.Identity.AndroidRelease != "14" || result.Identity.APILevel != 34 {
		t.Fatalf("identity = %#v", result.Identity)
	}
	if result.GMS == nil ||
		result.GMS.Tag != "redroid-cloud/redroid:14.0.0-identity-gms-r2" ||
		!result.GMS.HasGMS {
		t.Fatalf("gms = %#v", result.GMS)
	}
	if len(fake.builds) != 2 {
		t.Fatalf("builds = %d", len(fake.builds))
	}

	identity := fake.builds[0]
	if identity.request.BuildArgs["BASE"] != "redroid/redroid@sha256:"+strings.Repeat("c", 64) {
		t.Fatalf("identity base = %q", identity.request.BuildArgs["BASE"])
	}
	// The applet has to be the one for the requested architecture, and it has
	// to be executable: the init hook runs it.
	applet, ok := identity.entries["magisk"]
	if !ok || applet.body != "applet-x86_64" || applet.mode != 0o755 {
		t.Fatalf("magisk entry = %#v", applet)
	}
	// embed.FS drops the executable bit, so the script's mode is set by hand.
	script, ok := identity.entries["overlay/system/etc/redroid-cloud/apply-identity.sh"]
	if !ok || script.mode != 0o755 {
		t.Fatalf("apply-identity.sh = %#v", script)
	}
	if _, ok := identity.entries["Dockerfile"]; !ok {
		t.Fatal("identity context carries no Dockerfile")
	}
	// The Dockerfile COPYs it, so a context without it fails the build; and
	// without it in the image an allocator crash leaves media.codec unable to
	// encode (MC-T4).
	// The base's own library, patched, read from the base the build is for.
	gralloc, ok := identity.entries["gralloc/gralloc.gbm.so"]
	if !ok || gralloc.body != string(testGrallocOutput) || gralloc.mode != 0o644 {
		t.Fatalf("gralloc entry = %#v", gralloc)
	}
	if len(fake.reads) != 1 ||
		fake.reads[0] != "redroid/redroid@sha256:"+strings.Repeat("c", 64)+" /vendor/lib64/hw/gralloc.gbm.so" {
		t.Fatalf("image reads = %v", fake.reads)
	}
	codecRC, ok := identity.entries["overlay/system/etc/init/redroid-cloud-media-codec.rc"]
	if !ok || !strings.Contains(codecRC.body, "restart vendor.media.omx") {
		t.Fatalf("media codec rc = %#v", codecRC)
	}
	if _, ok := identity.entries["gapps/system/product/app/Phonesky/Phonesky.apk"]; ok {
		t.Fatal("the identity context must not carry the GMS payload")
	}

	// The GMS image layers on the identity image by tag: that image exists in
	// no registry, so a digest reference would be unresolvable.
	gms := fake.builds[1]
	if gms.request.BuildArgs["BASE"] != "redroid-cloud/redroid:14.0.0-identity-r2" {
		t.Fatalf("gms base = %q", gms.request.BuildArgs["BASE"])
	}
	if gms.request.Dockerfile != "Dockerfile.gms" {
		t.Fatalf("gms dockerfile = %q", gms.request.Dockerfile)
	}
	for _, name := range []string{
		"gapps/system/product/app/Phonesky/Phonesky.apk",
		"gapps/system/system_ext/priv-app/GmsCore/GmsCore.apk",
		"gms/redroid-cloud-gms.rc",
	} {
		if _, ok := gms.entries[name]; !ok {
			t.Fatalf("gms context is missing %s", name)
		}
	}
	// Every file carries the build's time: COPY keeps it, and an APK dated
	// 1970 left GmsCore unable to start (13章 8.2). Payload files are 0644,
	// as AOSP ships them.
	for _, build := range fake.builds {
		for name, entry := range build.entries {
			if !entry.modTime.Equal(buildTime) {
				t.Fatalf("%s mtime = %v, want %v", name, entry.modTime, buildTime)
			}
		}
	}
	if payload := gms.entries["gapps/system/system_ext/priv-app/GmsCore/GmsCore.apk"]; payload.mode != 0o644 {
		t.Fatalf("GmsCore.apk mode = %o", payload.mode)
	}
	// META-INF and the installer are recovery scaffolding for flashing a real
	// handset and have no business inside an image.
	for name := range gms.entries {
		if strings.Contains(name, "META-INF") || strings.Contains(name, "installer.sh") {
			t.Fatalf("gms context carries recovery scaffolding: %s", name)
		}
	}
}

func TestBuildStopsWhenAPayloadFailsItsChecksum(t *testing.T) {
	apk, _ := magiskAPK(t, "applet")
	gapps, gappsSum := gappsZIP(t)
	server := payloadServer(t, map[string][]byte{
		"/magisk.apk": apk,
		"/gapps.zip":  gapps,
	})
	fake := &fakeDocker{}
	builder := newTestBuilder(t, server, strings.Repeat("f", 64), gappsSum, fake)

	_, err := builder.Build(context.Background(), Options{
		Base:         "redroid/redroid@sha256:" + strings.Repeat("c", 64),
		Version:      "14.0.0",
		Revision:     1,
		Architecture: "x86_64",
	}, nil)
	if !errors.Is(err, ErrChecksum) {
		t.Fatalf("error = %v, want a checksum failure", err)
	}
	if len(fake.builds) != 0 {
		t.Fatal("a build ran on an unverified payload")
	}
}

// The identity image is a complete artifact on its own, so a GMS step that
// fails afterwards must not throw it away - rerunning would rebuild an image
// that is already there and already correct.
func TestBuildKeepsTheIdentityImageWhenTheGMSStepFails(t *testing.T) {
	apk, apkSum := magiskAPK(t, "applet")
	gapps, gappsSum := gappsZIP(t)
	server := payloadServer(t, map[string][]byte{
		"/magisk.apk": apk,
		"/gapps.zip":  gapps,
	})
	fake := &fakeDocker{
		failOn: "identity-gms",
		digests: map[string]string{
			"redroid-cloud/redroid:13.0.0-identity-r3": "redroid-cloud/redroid@sha256:" + strings.Repeat("d", 64),
		},
	}
	builder := newTestBuilder(t, server, apkSum, gappsSum, fake)

	result, err := builder.Build(context.Background(), Options{
		Base:         "redroid/redroid@sha256:" + strings.Repeat("c", 64),
		Version:      "13.0.0",
		Revision:     3,
		WithGMS:      true,
		Architecture: "x86_64",
	}, nil)
	if err == nil {
		t.Fatal("Build() succeeded despite a failing GMS step")
	}
	if result.Identity.Tag != "redroid-cloud/redroid:13.0.0-identity-r3" {
		t.Fatalf("identity = %#v", result.Identity)
	}
	if result.GMS != nil {
		t.Fatalf("gms = %#v", result.GMS)
	}
}

// x86_64 Android 14 on an image with translation takes the arm64 14.0.0 row
// from the table, and the artifact says so: the payload's architecture is the
// one fact an operator cannot read off the tag.
func TestBuildUsesTheArm64PayloadOnATranslatingImage(t *testing.T) {
	apk, apkSum := magiskAPK(t, "applet")
	gapps, gappsSum := gappsZIP(t)
	server := payloadServer(t, map[string][]byte{
		"/magisk.apk":    apk,
		"/arm64-14.zip":  gapps,
		"/x86_64-13.zip": []byte("wrong payload"),
	})
	originalX86, originalARM := gappsPayloads[ArchX8664], gappsPayloads[ArchARM64]
	t.Cleanup(func() {
		gappsPayloads[ArchX8664], gappsPayloads[ArchARM64] = originalX86, originalARM
	})
	gappsPayloads[ArchX8664] = []GAppsPayload{{
		AndroidRelease: "13", Version: "13.0.0",
		Asset: Asset{URL: server.URL + "/x86_64-13.zip", SHA256: strings.Repeat("0", 64)},
	}}
	gappsPayloads[ArchARM64] = []GAppsPayload{{
		AndroidRelease: "14", Version: "14.0.0",
		Asset: Asset{URL: server.URL + "/arm64-14.zip", SHA256: gappsSum},
	}}
	fake := &fakeDocker{digests: map[string]string{
		"redroid-cloud/redroid:14.0.0-identity-r4":     "redroid-cloud/redroid@sha256:" + strings.Repeat("a", 64),
		"redroid-cloud/redroid:14.0.0-identity-gms-r4": "redroid-cloud/redroid@sha256:" + strings.Repeat("b", 64),
	}}
	builder := newTestBuilder(t, server, apkSum, gappsSum, fake)
	builder.config.GApps = Asset{}
	var details []string

	result, err := builder.Build(context.Background(), Options{
		Base:         "redroid/redroid@sha256:" + strings.Repeat("c", 64),
		Version:      "14.0.0",
		Revision:     4,
		WithGMS:      true,
		Translation:  true,
		Architecture: ArchX8664,
	}, func(step Step) {
		if step.Phase == PhaseFetchGApps {
			details = append(details, step.Detail)
		}
	})
	if err != nil {
		t.Fatalf("Build() error = %v", err)
	}
	if result.GMS == nil || result.GMS.GAppsVersion != "14.0.0" ||
		!result.GMS.GAppsMatched || !result.GMS.GAppsTranslated {
		t.Fatalf("gms = %#v", result.GMS)
	}
	if len(details) != 1 || !strings.Contains(details[0], "14.0.0-arm64") {
		t.Fatalf("fetch step = %#v", details)
	}
	// The Magisk applet stays x86_64: it runs natively, only GMS is translated.
	if applet := fake.builds[0].entries["magisk"]; applet.body != "applet-x86_64" {
		t.Fatalf("magisk entry = %#v", applet)
	}
}

// Without a RepoDigest the catalog cannot pin the image and the Controller
// cannot create a container from it, so that is a failed build rather than a
// partial success.
func TestBuildRefusesAnImageWithNoRepoDigest(t *testing.T) {
	apk, apkSum := magiskAPK(t, "applet")
	gapps, gappsSum := gappsZIP(t)
	server := payloadServer(t, map[string][]byte{
		"/magisk.apk": apk,
		"/gapps.zip":  gapps,
	})
	builder := newTestBuilder(t, server, apkSum, gappsSum, &fakeDocker{})

	_, err := builder.Build(context.Background(), Options{
		Base:         "redroid/redroid@sha256:" + strings.Repeat("c", 64),
		Version:      "16.0.0",
		Revision:     1,
		Architecture: "x86_64",
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "repo digest") {
		t.Fatalf("error = %v", err)
	}
}

func TestBuildRefusesOptionsItCannotReproduce(t *testing.T) {
	builder := newTestBuilder(t, nil, strings.Repeat("a", 64), strings.Repeat("b", 64), &fakeDocker{})
	for _, options := range []Options{
		{Base: "redroid/redroid:14.0.0-latest", Version: "14.0.0", Revision: 1, Architecture: "x86_64"},
		{Base: "redroid/redroid@sha256:x", Version: "14.0.0; rm -rf /", Revision: 1, Architecture: "x86_64"},
		{Base: "redroid/redroid@sha256:x", Version: "14.0.0", Revision: 0, Architecture: "x86_64"},
		{Base: "redroid/redroid@sha256:x", Version: "14.0.0", Revision: 1, Architecture: "riscv"},
	} {
		if _, err := builder.Build(context.Background(), options, nil); !errors.Is(err, ErrInvalidOptions) {
			t.Fatalf("Build(%#v) error = %v", options, err)
		}
	}
}

func newTestBuilder(
	t *testing.T,
	server *httptest.Server,
	magiskSum string,
	gappsSum string,
	dockerClient imageBuilder,
) *Builder {
	t.Helper()
	base := ""
	if server != nil {
		base = server.URL
	}
	builder, err := NewBuilder(Config{
		Magisk:          Asset{URL: base + "/magisk.apk", SHA256: magiskSum},
		GApps:           Asset{URL: base + "/gapps.zip", SHA256: gappsSum},
		DownloadTimeout: 30 * time.Second,
	}, dockerClient)
	if err != nil {
		t.Fatalf("NewBuilder() error = %v", err)
	}
	// The test server is plain HTTP on loopback; the environment proxy must not
	// be consulted for it.
	builder.client = &http.Client{Timeout: 30 * time.Second}
	builder.now = func() time.Time { return buildTime }
	// The real patch is written against reDroid's own library, which is not
	// in this repository; builds here patch a stand-in of the same shape.
	builder.gralloc = testGrallocPatch
	builder.retryDelays = []time.Duration{time.Millisecond, time.Millisecond}
	return builder
}

var buildTime = time.Date(2026, 9, 17, 14, 0, 0, 0, time.UTC)

func TestMain(m *testing.M) {
	// Payloads land in temp files; keep them out of the developer's real one.
	dir, err := os.MkdirTemp("", "imagebuild-test-*")
	if err != nil {
		panic(err)
	}
	os.Setenv("TMPDIR", dir)
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}
