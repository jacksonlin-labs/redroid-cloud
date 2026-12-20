package imagebuild

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	redroidimage "github.com/jacksonlin-labs/redroid-cloud/controller/third_party/redroid"
)

// ErrGrallocUnknown stops a build whose base carries a gralloc.gbm.so this
// repository has no patch for. Shipping it unpatched would bring back the
// allocator crash (MC-T4) without anyone deciding to; a new base needs its own
// entry in gralloc-patch.json first.
var ErrGrallocUnknown = errors.New("base image carries an unknown gralloc.gbm.so")

// grallocContextPath is where the patched library sits in the identity build
// context; the Dockerfile COPYs it over the base image's copy.
const grallocContextPath = "gralloc/gralloc.gbm.so"

// grallocSizeLimit bounds the read from the base image; the library is 49 KiB.
const grallocSizeLimit = 1 << 20

type grallocPatch struct {
	Path         string `json:"path"`
	InputSHA256  string `json:"inputSha256"`
	OutputSHA256 string `json:"outputSha256"`
	// Unpatched lists libraries known not to need the patch; they go into the
	// image unchanged instead of stopping the build.
	Unpatched []struct {
		SHA256 string `json:"sha256"`
	} `json:"unpatched"`
	Patches []struct {
		Offset int    `json:"offset"`
		Old    string `json:"old"`
		New    string `json:"new"`
	} `json:"patches"`
}

func loadGrallocPatch() (grallocPatch, error) {
	var spec grallocPatch
	raw, err := redroidimage.Context.ReadFile("gralloc-patch.json")
	if err != nil {
		return spec, fmt.Errorf("read embedded gralloc-patch.json: %w", err)
	}
	if err := json.Unmarshal(raw, &spec); err != nil {
		return spec, fmt.Errorf("parse gralloc-patch.json: %w", err)
	}
	return spec, nil
}

// patchGralloc returns the patched library, refusing any input that is not
// byte-for-byte the one the patch was written against: a sha256 mismatch, a
// site whose bytes differ, or an output that does not hash as expected. A
// library listed as unpatched comes back unchanged.
func patchGralloc(spec grallocPatch, input []byte) ([]byte, error) {
	got := sha256Hex(input)
	for _, known := range spec.Unpatched {
		if got == known.SHA256 {
			return bytes.Clone(input), nil
		}
	}
	if got != spec.InputSHA256 {
		return nil, fmt.Errorf("%w: sha256 %s", ErrGrallocUnknown, got)
	}
	output := bytes.Clone(input)
	for _, site := range spec.Patches {
		old, err := hex.DecodeString(site.Old)
		if err != nil {
			return nil, fmt.Errorf("gralloc patch at %d: old bytes: %w", site.Offset, err)
		}
		replacement, err := hex.DecodeString(site.New)
		if err != nil {
			return nil, fmt.Errorf("gralloc patch at %d: new bytes: %w", site.Offset, err)
		}
		end := site.Offset + len(old)
		if len(old) != len(replacement) || site.Offset < 0 || end > len(output) {
			return nil, fmt.Errorf("gralloc patch at %d does not fit the library", site.Offset)
		}
		if !bytes.Equal(output[site.Offset:end], old) {
			return nil, fmt.Errorf("gralloc patch at %d: unexpected bytes %x", site.Offset, output[site.Offset:end])
		}
		copy(output[site.Offset:end], replacement)
	}
	if got := sha256Hex(output); got != spec.OutputSHA256 {
		return nil, fmt.Errorf("patched gralloc sha256 %s, want %s", got, spec.OutputSHA256)
	}
	return output, nil
}

// patchedGralloc reads the base image's library and patches it.
func (builder *Builder) patchedGralloc(ctx context.Context, base string) ([]byte, error) {
	spec := builder.gralloc
	input, err := builder.docker.ReadImageFile(ctx, base, spec.Path, grallocSizeLimit)
	if err != nil {
		return nil, fmt.Errorf("read %s from %s: %w", spec.Path, base, err)
	}
	return patchGralloc(spec, input)
}

func sha256Hex(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}
