package imagebuild

import (
	"context"
	"errors"
	"sync"
)

// TranslationLibrary is the file that decides whether an x86_64 reDroid image
// can run arm64 code.
//
// It is the only reliable signal. reDroid 16 sets ro.product.cpu.abilist to
// include arm64-v8a, ro.dalvik.vm.native.bridge=libnb.so and
// ro.enable.native.bridge.exec=1 while shipping no translation library at all:
// the properties promise what the image cannot do. See
// docs/platform/lan-test-deployment.md.
const TranslationLibrary = "/system/lib64/libndk_translation.so"

// FileProber answers whether a path exists inside an image, without running it.
type FileProber interface {
	ImageHasFile(ctx context.Context, image string, path string) (bool, error)
}

// TranslationDetector reports whether a base image carries NDK translation,
// remembering the answer per digest.
//
// Caching by digest is safe because a digest names immutable content; a probe
// that failed is not cached, so a daemon hiccup does not stick.
type TranslationDetector struct {
	prober FileProber
	mu     sync.Mutex
	known  map[string]bool
}

func NewTranslationDetector(prober FileProber) (*TranslationDetector, error) {
	if prober == nil {
		return nil, errors.New("translation detector requires a file prober")
	}
	return &TranslationDetector{prober: prober, known: map[string]bool{}}, nil
}

// HasTranslation reports whether image - a digest-pinned reference - contains
// TranslationLibrary.
func (detector *TranslationDetector) HasTranslation(
	ctx context.Context,
	image string,
) (bool, error) {
	detector.mu.Lock()
	answer, ok := detector.known[image]
	detector.mu.Unlock()
	if ok {
		return answer, nil
	}
	answer, err := detector.prober.ImageHasFile(ctx, image, TranslationLibrary)
	if err != nil {
		return false, err
	}
	detector.mu.Lock()
	detector.known[image] = answer
	detector.mu.Unlock()
	return answer, nil
}
