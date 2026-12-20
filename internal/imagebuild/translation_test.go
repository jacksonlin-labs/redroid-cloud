package imagebuild

import (
	"context"
	"errors"
	"testing"
)

type fakeProber struct {
	files map[string]bool
	err   error
	calls []string
}

func (fake *fakeProber) ImageHasFile(
	_ context.Context,
	image string,
	path string,
) (bool, error) {
	fake.calls = append(fake.calls, image+" "+path)
	if fake.err != nil {
		return false, fake.err
	}
	return fake.files[image], nil
}

const (
	image14 = "redroid/redroid@sha256:14"
	image16 = "redroid/redroid@sha256:16"
)

// The library is the only signal; the answer is kept per digest because a
// digest cannot change what it names.
func TestTranslationDetectorChecksTheLibraryOncePerDigest(t *testing.T) {
	prober := &fakeProber{files: map[string]bool{image14: true}}
	detector, err := NewTranslationDetector(prober)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		got, err := detector.HasTranslation(context.Background(), image14)
		if err != nil || !got {
			t.Fatalf("14: %v %v", got, err)
		}
		got, err = detector.HasTranslation(context.Background(), image16)
		if err != nil || got {
			t.Fatalf("16: %v %v", got, err)
		}
	}
	want := []string{
		image14 + " " + TranslationLibrary,
		image16 + " " + TranslationLibrary,
	}
	if len(prober.calls) != len(want) {
		t.Fatalf("calls = %#v", prober.calls)
	}
	for index := range want {
		if prober.calls[index] != want[index] {
			t.Fatalf("calls = %#v", prober.calls)
		}
	}
}

// A failed probe says nothing about the image, so it must not be remembered.
func TestTranslationDetectorDoesNotCacheFailures(t *testing.T) {
	prober := &fakeProber{err: errors.New("daemon down")}
	detector, _ := NewTranslationDetector(prober)
	if _, err := detector.HasTranslation(context.Background(), image14); err == nil {
		t.Fatal("expected the probe error")
	}
	prober.err = nil
	prober.files = map[string]bool{image14: true}
	got, err := detector.HasTranslation(context.Background(), image14)
	if err != nil || !got {
		t.Fatalf("after recovery: %v %v", got, err)
	}
	if len(prober.calls) != 2 {
		t.Fatalf("calls = %#v", prober.calls)
	}
}

func TestTranslationDetectorRequiresAProber(t *testing.T) {
	if _, err := NewTranslationDetector(nil); err == nil {
		t.Fatal("expected an error")
	}
}
