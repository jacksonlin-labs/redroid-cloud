package imagebuild

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
)

// The two architectures this project builds for. The token is the one Magisk
// uses inside its APK (lib/<arch>/libmagisk.so), and it also selects the GApps
// payload - both are architecture-specific artifacts and there is no reason for
// two spellings of the same fact.
const (
	ArchX8664 = "x86_64"
	ArchARM64 = "arm64-v8a"
)

var (
	// ErrGMSPayloadUnavailable means MindTheGapps publishes nothing for this
	// architecture and Android release, and the caller did not accept the
	// newest payload as a substitute.
	ErrGMSPayloadUnavailable = errors.New("no GApps payload for this Android release")
	// ErrGMSPayloadUnpinned means the table names a release whose checksum
	// nobody has recorded yet. Building it would mean trusting whatever the
	// download returns, which is the one thing pinning exists to prevent.
	ErrGMSPayloadUnpinned = errors.New("GApps payload is not pinned")
)

// GAppsPayload is one MindTheGapps release: which Android it targets, and the
// pinned bytes.
type GAppsPayload struct {
	// AndroidRelease is the major version the payload targets ("13").
	AndroidRelease string
	// Version is MindTheGapps' own version segment ("13.0.0", "12.1.0").
	Version string
	Asset
}

// Pinned reports whether the payload can actually be built - see
// ErrGMSPayloadUnpinned.
func (payload GAppsPayload) Pinned() bool { return len(payload.SHA256) == 64 }

// gappsPayloads is the published MindTheGapps matrix, by architecture and
// Android release.
//
// It is a table rather than one pinned URL because MindTheGapps is published
// per Android version: the priv-app permission allowlists, the overlays and the
// framework APIs it hooks are all version-specific, so a payload built for one
// release is not a drop-in for another.
//
// The asymmetry between the two architectures is the upstream's, not ours: the
// org publishes arm64 for every release up to 17 and still ships new builds for
// them, while x86_64 stopped at 13.0.0 in October 2023. Nothing here can
// invent an x86_64 payload for Android 14 and up.
var gappsPayloads = map[string][]GAppsPayload{
	ArchX8664: {
		{
			AndroidRelease: "12",
			Version:        "12.1.0",
			Asset: Asset{
				URL: release("12.1.0-x86_64", "MindTheGapps-12.1.0-x86_64-20231025_201056"),
				// Pinned by downloading the asset and hashing it
				// (scripts/pin-gapps-payload.sh): GitHub reports no digest for
				// releases this old.
				SHA256: "bc3d06d2f497189fcc6c9aa62c801572195b98d6c24085505dfa279f" +
					"beebcf6e",
			},
		},
		{
			AndroidRelease: "13",
			Version:        "13.0.0",
			Asset: Asset{
				URL: release("13.0.0-x86_64", "MindTheGapps-13.0.0-x86_64-20231025_201203"),
				SHA256: "2076179bcb6f30e78853d52cf70a4bd1d27502c3852332195e5356816" +
					"cddfdd9",
			},
		},
	},
	ArchARM64: {
		{
			AndroidRelease: "8",
			Version:        "8.1.0",
			Asset: Asset{
				URL: release("8.1.0-arm64", "MindTheGapps-8.1.0-arm64-20180808_153856"),
				SHA256: "869632ae368b725b42ad79c358b99a27ff2c1949834bfb9cf2a4ffe2" +
					"35748662",
			},
		},
		{
			AndroidRelease: "9",
			Version:        "9.0.0",
			Asset: Asset{
				URL: release("9.0.0-arm64", "MindTheGapps-9.0.0-arm64-20230922_081118"),
				SHA256: "1afb532f8e70962ceeeff1e637afa3ed5a38b30a2af0a215cefde343" +
					"ec9d151a",
			},
		},
		{
			AndroidRelease: "10",
			Version:        "10.0.0",
			Asset: Asset{
				URL: release("10.0.0-arm64", "MindTheGapps-10.0.0-arm64-20230922_081111"),
				SHA256: "4c7b5db85bb29c607fa6e224acf995567b6c670b47f921910bf084b7" +
					"8109a28c",
			},
		},
		{
			AndroidRelease: "11",
			Version:        "11.0.0",
			Asset: Asset{
				URL: release("11.0.0-arm64", "MindTheGapps-11.0.0-arm64-20230922_081122"),
				SHA256: "a34e054b952b8d5117e5c011b807ef25be1f02d71f0d1ce11db42e89" +
					"da2962ce",
			},
		},
		{
			AndroidRelease: "12",
			Version:        "12.1.0",
			Asset: Asset{
				URL: release("12.1.0-arm64", "MindTheGapps-12.1.0-arm64-20231025_200924"),
				SHA256: "8df6bc0b19660ca1586f0a65d3c0eb21554d6bf65d78fd1cd94a30df" +
					"457cdc70",
			},
		},
		{
			AndroidRelease: "13",
			Version:        "13.0.0",
			Asset: Asset{
				URL: release("13.0.0-arm64", "MindTheGapps-13.0.0-arm64-20231025_200931"),
				SHA256: "3ff2edaa75406eb4214402fca6906d4b413ab50afdb1af033d9e3969" +
					"92338d0b",
			},
		},
		{
			AndroidRelease: "14",
			Version:        "14.0.0",
			Asset: Asset{
				URL: release("14.0.0-arm64", "MindTheGapps-14.0.0-arm64-20250203_200051"),
				SHA256: "6e1c3616862ce5b33e2b96074f86ae846eb1351a26a980e1ed140f8a" +
					"7e7a4fd6",
			},
		},
		{
			AndroidRelease: "15",
			Version:        "15.0.0",
			Asset: Asset{
				URL: release("15.0.0-arm64", "MindTheGapps-15.0.0-arm64-20260915_032013"),
				// GitHub computes digests for recent uploads, so these three
				// are pinned from the release API rather than by download.
				SHA256: "e979601ef70b03d9214ea24ca7a103cb408ab102718fff38ec170a6" +
					"ca03e263d",
			},
		},
		{
			AndroidRelease: "16",
			Version:        "16.0.0",
			Asset: Asset{
				URL: release("16.0.0-arm64", "MindTheGapps-16.0.0-arm64-20260915_222150"),
				SHA256: "d60f550e4dc96606644fbbf886a9892d1391a607225e861ceaef27bd" +
					"999bc6a3",
			},
		},
		{
			AndroidRelease: "17",
			Version:        "17.0.0",
			Asset: Asset{
				URL: release("17.0.0-arm64", "MindTheGapps-17.0.0-arm64-20260915_222140"),
				SHA256: "14b6deb59a2af41eb65d1782079a3688cda0f67d5f000b9a08a2f035" +
					"ccce187a",
			},
		},
	},
}

func release(repository string, tag string) string {
	return "https://github.com/MindTheGapps/" + repository +
		"/releases/download/" + tag + "/" + tag + ".zip"
}

// ArchFromImage maps what Docker reports for an image onto the token used here.
//
// The build's architecture comes from the image it is layering onto, not from
// the host: an operator running an amd64 host must not be handed arm64 payloads
// because someone changed a setting, and the base image is the only thing that
// states the answer without ambiguity.
func ArchFromImage(architecture string) (string, error) {
	switch architecture {
	case "amd64", "x86_64":
		return ArchX8664, nil
	case "arm64", "aarch64", "arm64-v8a":
		return ArchARM64, nil
	default:
		return "", fmt.Errorf(
			"%w: unsupported image architecture %q",
			ErrInvalidOptions, architecture,
		)
	}
}

// GAppsPayloadsFor lists what MindTheGapps publishes for one architecture,
// oldest Android first.
func GAppsPayloadsFor(arch string) []GAppsPayload {
	payloads := append([]GAppsPayload(nil), gappsPayloads[arch]...)
	sort.Slice(payloads, func(left, right int) bool {
		return releaseOrder(payloads[left].AndroidRelease) <
			releaseOrder(payloads[right].AndroidRelease)
	})
	return payloads
}

// NewestGAppsPayload is what an operator is offered when their Android release
// has no payload of its own.
func NewestGAppsPayload(arch string) (GAppsPayload, bool) {
	payloads := GAppsPayloadsFor(arch)
	for index := len(payloads) - 1; index >= 0; index-- {
		if payloads[index].Pinned() {
			return payloads[index], true
		}
	}
	return GAppsPayload{}, false
}

// GAppsResolution is the payload one build will use, and how it relates to the
// image it goes into.
type GAppsResolution struct {
	Payload GAppsPayload
	// Architecture is the payload's, which differs from the base image's
	// exactly when Translated is set.
	Architecture string
	// Matched says the payload targets the image's Android release. A
	// translated payload is a match: it is the right release, run through the
	// image's own NDK translation.
	Matched bool
	// Translated says an arm64 payload goes onto an x86_64 image and runs
	// through libndk_translation.
	Translated bool
}

// ResolveGApps picks the payload for one build.
//
// The order is:
//
//  1. a payload for the image's own architecture and Android release;
//  2. on an x86_64 image that carries NDK translation, the arm64 payload for
//     the same release. MindTheGapps stopped publishing x86_64 after 13, and
//     reDroid 13 and 14 ship libndk_translation.so. Measured on Android 14
//     (2026-09-17, after the build-context mtime fix): Chimera modules
//     listed, current_config.fb written, no ANR, the Google sign-in page
//     opens. The "arm64 GmsCore never starts" verdict before that was the
//     1970 file dates, which broke every console build alike (13章 8.2);
//  3. otherwise the build is refused unless the caller explicitly accepted the
//     newest payload for the image's architecture. Layering Android 13's GApps
//     onto Android 16 produces an image that boots and looks right, which is
//     exactly why it must not happen without somebody saying so.
//
// hasTranslation is only consulted for x86_64 images, and only a check for the
// library itself may set it: reDroid 16 advertises arm64 in abilist and names a
// native bridge while shipping no translation library at all.
func ResolveGApps(
	arch string,
	androidRelease string,
	hasTranslation bool,
	acceptNewest bool,
) (GAppsResolution, error) {
	if payload, ok := payloadFor(arch, androidRelease); ok {
		if !payload.Pinned() {
			return GAppsResolution{}, fmt.Errorf(
				"%w: MindTheGapps %s for %s has no recorded SHA-256",
				ErrGMSPayloadUnpinned, payload.Version, arch,
			)
		}
		return GAppsResolution{Payload: payload, Architecture: arch, Matched: true}, nil
	}
	if arch == ArchX8664 && hasTranslation {
		// An unpinned arm64 row falls through rather than failing: the
		// operator can still choose the substitute, which is what they would
		// have been offered without translation.
		if payload, ok := payloadFor(ArchARM64, androidRelease); ok && payload.Pinned() {
			return GAppsResolution{
				Payload:      payload,
				Architecture: ArchARM64,
				Matched:      true,
				Translated:   true,
			}, nil
		}
	}
	if !acceptNewest {
		return GAppsResolution{}, fmt.Errorf(
			"%w: MindTheGapps publishes no %s build for Android %s",
			ErrGMSPayloadUnavailable, arch, androidRelease,
		)
	}
	newest, ok := NewestGAppsPayload(arch)
	if !ok {
		return GAppsResolution{}, fmt.Errorf(
			"%w: no pinned %s payload to fall back to",
			ErrGMSPayloadUnavailable, arch,
		)
	}
	return GAppsResolution{Payload: newest, Architecture: arch}, nil
}

func payloadFor(arch string, androidRelease string) (GAppsPayload, bool) {
	for _, payload := range gappsPayloads[arch] {
		if payload.AndroidRelease == androidRelease {
			return payload, true
		}
	}
	return GAppsPayload{}, false
}

func releaseOrder(androidRelease string) int {
	major, err := strconv.Atoi(androidRelease)
	if err != nil {
		return 0
	}
	return major
}
