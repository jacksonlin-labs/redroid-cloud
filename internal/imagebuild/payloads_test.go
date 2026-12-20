package imagebuild

import (
	"errors"
	"testing"
)

// The asymmetry is the upstream's: MindTheGapps publishes arm64 for every
// release it supports and stopped shipping x86_64 after 13.0.0. Encoding that
// is the whole point of the table.
func TestPayloadMatrixMatchesWhatUpstreamPublishes(t *testing.T) {
	x86 := map[string]bool{}
	for _, payload := range GAppsPayloadsFor(ArchX8664) {
		x86[payload.AndroidRelease] = true
	}
	if !x86["12"] || !x86["13"] {
		t.Fatalf("x86_64 must cover 12 and 13: %#v", x86)
	}
	for _, release := range []string{"14", "15", "16", "17"} {
		if x86[release] {
			t.Fatalf("x86_64 has no Android %s payload upstream", release)
		}
	}
	arm := map[string]bool{}
	for _, payload := range GAppsPayloadsFor(ArchARM64) {
		arm[payload.AndroidRelease] = true
	}
	for _, release := range []string{"12", "13", "14", "15", "16", "17"} {
		if !arm[release] {
			t.Fatalf("arm64 is missing Android %s", release)
		}
	}
}

// A table entry that names a release but carries no checksum fails closed, so
// an unpinned row is indistinguishable from a missing one at build time. Every
// row the table claims to support has to be pinned.
func TestEveryPayloadInTheTableIsPinned(t *testing.T) {
	for _, arch := range []string{ArchX8664, ArchARM64} {
		for _, payload := range GAppsPayloadsFor(arch) {
			if !payload.Pinned() {
				t.Errorf(
					"%s Android %s (%s) has no SHA-256; run scripts/pin-gapps-payload.sh",
					arch, payload.AndroidRelease, payload.Version,
				)
			}
		}
	}
}

func TestArchFromImageRejectsWhatItCannotBuildFor(t *testing.T) {
	for image, want := range map[string]string{
		"amd64": ArchX8664, "x86_64": ArchX8664,
		"arm64": ArchARM64, "aarch64": ArchARM64,
	} {
		got, err := ArchFromImage(image)
		if err != nil || got != want {
			t.Fatalf("ArchFromImage(%q) = %q, %v", image, got, err)
		}
	}
	if _, err := ArchFromImage("riscv64"); !errors.Is(err, ErrInvalidOptions) {
		t.Fatalf("error = %v", err)
	}
}

func TestResolveGAppsPrefersAnExactMatch(t *testing.T) {
	// Translation must not pull an x86_64 image off its own payload.
	got, err := ResolveGApps(ArchX8664, "13", true, false)
	if err != nil || !got.Matched || got.Translated ||
		got.Architecture != ArchX8664 || got.Payload.Version != "13.0.0" {
		t.Fatalf("resolution=%#v err=%v", got, err)
	}
}

// x86_64 Android 14 has no payload upstream, but reDroid 14 ships
// libndk_translation.so and the arm64 14.0.0 payload runs through it (13章
// 8.2). That is a version match, not a substitute.
func TestResolveGAppsUsesTheArm64PayloadWhenTheImageTranslates(t *testing.T) {
	got, err := ResolveGApps(ArchX8664, "14", true, false)
	if err != nil {
		t.Fatalf("ResolveGApps() error = %v", err)
	}
	if !got.Matched || !got.Translated || got.Architecture != ArchARM64 ||
		got.Payload.Version != "14.0.0" {
		t.Fatalf("resolution = %#v", got)
	}
}

// reDroid 15 and 16 have no translation library, so the same release falls to
// the existing rule: refused by default, newest x86_64 only with consent.
func TestResolveGAppsWithoutTranslationKeepsTheSubstituteRule(t *testing.T) {
	if _, err := ResolveGApps(ArchX8664, "14", false, false); !errors.Is(
		err, ErrGMSPayloadUnavailable,
	) {
		t.Fatalf("error = %v", err)
	}
	got, err := ResolveGApps(ArchX8664, "14", false, true)
	if err != nil || got.Matched || got.Translated ||
		got.Architecture != ArchX8664 || got.Payload.AndroidRelease != "13" {
		t.Fatalf("resolution=%#v err=%v", got, err)
	}
}

// Translation only helps when the arm64 payload for that release exists;
// Android 18 has none, so the substitute rule still applies.
func TestResolveGAppsWithTranslationButNoArm64Release(t *testing.T) {
	if _, err := ResolveGApps(ArchX8664, "18", true, false); !errors.Is(
		err, ErrGMSPayloadUnavailable,
	) {
		t.Fatalf("error = %v", err)
	}
	got, err := ResolveGApps(ArchX8664, "18", true, true)
	if err != nil || got.Translated || got.Architecture != ArchX8664 {
		t.Fatalf("resolution=%#v err=%v", got, err)
	}
}

// An arm64 image never looks at the translation flag.
func TestResolveGAppsOnArm64IsUnchanged(t *testing.T) {
	got, err := ResolveGApps(ArchARM64, "16", true, false)
	if err != nil || !got.Matched || got.Translated || got.Architecture != ArchARM64 {
		t.Fatalf("resolution=%#v err=%v", got, err)
	}
	if _, err := ResolveGApps(ArchARM64, "7", true, false); !errors.Is(
		err, ErrGMSPayloadUnavailable,
	) {
		t.Fatalf("error = %v", err)
	}
}

// Layering Android 13's GApps onto Android 16 produces an image that boots and
// looks right, which is exactly why it cannot happen by default.
func TestResolveGAppsRefusesAMismatchUnlessItIsAccepted(t *testing.T) {
	if _, err := ResolveGApps(ArchX8664, "16", false, false); !errors.Is(
		err, ErrGMSPayloadUnavailable,
	) {
		t.Fatalf("error = %v", err)
	}
	got, err := ResolveGApps(ArchX8664, "16", false, true)
	if err != nil {
		t.Fatalf("accepted fallback still failed: %v", err)
	}
	if got.Matched {
		t.Fatal("a substitute must not report itself as a match")
	}
	if got.Payload.AndroidRelease != "13" {
		t.Fatalf("fallback = %#v, want the newest pinned x86_64 payload", got)
	}
}

// An unpinned arm64 row is not a reason to fail a translated build outright:
// it falls through to the substitute rule the operator would otherwise see.
func TestResolveGAppsSkipsAnUnpinnedArm64Row(t *testing.T) {
	original := gappsPayloads[ArchARM64]
	t.Cleanup(func() { gappsPayloads[ArchARM64] = original })
	gappsPayloads[ArchARM64] = []GAppsPayload{{
		AndroidRelease: "14",
		Version:        "14.0.0",
		Asset:          Asset{URL: "https://example.invalid/gapps.zip"},
	}}
	if _, err := ResolveGApps(ArchX8664, "14", true, false); !errors.Is(
		err, ErrGMSPayloadUnavailable,
	) {
		t.Fatalf("error = %v", err)
	}
}

// A table entry nobody has hashed yet must fail closed: building it would mean
// trusting whatever the download returns, which is what pinning prevents.
func TestResolveGAppsRefusesAnUnpinnedEntry(t *testing.T) {
	original := gappsPayloads[ArchX8664]
	t.Cleanup(func() { gappsPayloads[ArchX8664] = original })
	gappsPayloads[ArchX8664] = []GAppsPayload{{
		AndroidRelease: "13",
		Version:        "13.0.0",
		Asset:          Asset{URL: "https://example.invalid/gapps.zip"},
	}}
	if _, err := ResolveGApps(ArchX8664, "13", false, false); !errors.Is(
		err, ErrGMSPayloadUnpinned,
	) {
		t.Fatalf("error = %v", err)
	}
}
