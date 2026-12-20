package imagebuild

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	redroidimage "github.com/jacksonlin-labs/redroid-cloud/controller/third_party/redroid"
)

// A stand-in library: 64 bytes with two patch sites, and the spec for it.
var (
	testGrallocInput  = append(bytes.Repeat([]byte{0xcc}, 16), append([]byte{0x75, 0x07}, bytes.Repeat([]byte{0x90}, 46)...)...)
	testGrallocOutput = func() []byte {
		output := bytes.Clone(testGrallocInput)
		output[0], output[1] = 0xeb, 0xfe
		output[16], output[17] = 0x75, 0xf0
		return output
	}()
	testGrallocPatch = grallocPatch{
		Path:         "/vendor/lib64/hw/gralloc.gbm.so",
		InputSHA256:  sha256Hex(testGrallocInput),
		OutputSHA256: sha256Hex(testGrallocOutput),
		Patches: []struct {
			Offset int    `json:"offset"`
			Old    string `json:"old"`
			New    string `json:"new"`
		}{
			{Offset: 0, Old: "cccc", New: "ebfe"},
			{Offset: 16, Old: "7507", New: "75f0"},
		},
	}
)

func TestPatchGrallocAppliesEverySite(t *testing.T) {
	got, err := patchGralloc(testGrallocPatch, testGrallocInput)
	if err != nil {
		t.Fatalf("patchGralloc() error = %v", err)
	}
	if !bytes.Equal(got, testGrallocOutput) {
		t.Fatalf("patched = %x", got)
	}
	// The input is left alone: the builder never mutates what it read.
	if testGrallocInput[0] != 0xcc {
		t.Fatal("patchGralloc modified its input")
	}
}

func TestPatchGrallocRefusesAnyOtherLibrary(t *testing.T) {
	other := bytes.Clone(testGrallocInput)
	other[40] = 0x00
	if _, err := patchGralloc(testGrallocPatch, other); !errors.Is(err, ErrGrallocUnknown) {
		t.Fatalf("unknown library error = %v", err)
	}

	// Right hash, wrong bytes at a site: the spec and the library disagree.
	spec := testGrallocPatch
	spec.Patches = append(spec.Patches[:0:0], spec.Patches...)
	spec.Patches[1].Old = "7508"
	if _, err := patchGralloc(spec, testGrallocInput); err == nil ||
		!strings.Contains(err.Error(), "unexpected bytes") {
		t.Fatalf("site mismatch error = %v", err)
	}

	// Every site applied, but the result is not the one the spec promises.
	spec = testGrallocPatch
	spec.OutputSHA256 = strings.Repeat("0", 64)
	if _, err := patchGralloc(spec, testGrallocInput); err == nil ||
		!strings.Contains(err.Error(), "patched gralloc sha256") {
		t.Fatalf("output mismatch error = %v", err)
	}
}

func TestPatchGrallocPassesAListedLibraryThrough(t *testing.T) {
	other := []byte("a library that needs no patch")
	spec := testGrallocPatch
	spec.Unpatched = append(spec.Unpatched, struct {
		SHA256 string `json:"sha256"`
	}{SHA256: sha256Hex(other)})
	got, err := patchGralloc(spec, other)
	if err != nil || !bytes.Equal(got, other) {
		t.Fatalf("patchGralloc() = %q, %v", got, err)
	}
}

// A base with a library this repository has no patch for must not produce an
// image: shipping it unpatched would bring the allocator crash back silently.
func TestBuildStopsOnAnUnknownGralloc(t *testing.T) {
	apk, magiskSum := magiskAPK(t, "applet")
	server := payloadServer(t, map[string][]byte{"/magisk.apk": apk})
	fake := &fakeDocker{gralloc: []byte("some other gralloc")}
	builder := newTestBuilder(t, server, magiskSum, strings.Repeat("0", 64), fake)

	_, err := builder.Build(context.Background(), Options{
		Base:         "redroid/redroid@sha256:" + strings.Repeat("c", 64),
		Version:      "14.0.0",
		Revision:     2,
		Architecture: "x86_64",
	}, nil)
	if !errors.Is(err, ErrGrallocUnknown) {
		t.Fatalf("Build() error = %v", err)
	}
	if len(fake.builds) != 0 {
		t.Fatalf("built %d images from an unknown gralloc", len(fake.builds))
	}
}

// The shipped spec: it must load, and every site must be a same-length
// replacement at a plausible offset. Whether it matches reDroid's library is
// checked against the real file on LAN (see gralloc-patch.json).
func TestEmbeddedGrallocPatchIsWellFormed(t *testing.T) {
	spec, err := loadGrallocPatch()
	if err != nil {
		t.Fatalf("loadGrallocPatch() error = %v", err)
	}
	if spec.Path != "/vendor/lib64/hw/gralloc.gbm.so" ||
		len(spec.InputSHA256) != 64 || len(spec.OutputSHA256) != 64 ||
		len(spec.Patches) != 3 {
		t.Fatalf("spec = %+v", spec)
	}
	for _, site := range spec.Patches {
		if len(site.Old) != len(site.New) || len(site.Old) == 0 ||
			site.Offset <= 0 || site.Offset >= grallocSizeLimit {
			t.Fatalf("site = %+v", site)
		}
	}
	dockerfile, err := redroidimage.Context.ReadFile("Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(dockerfile), "COPY "+grallocContextPath+" "+spec.Path) {
		t.Fatal("the Dockerfile does not COPY the patched gralloc over the base's")
	}
}
