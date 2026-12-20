package domain

import (
	"slices"
	"strings"
	"testing"
)

func validDeviceProfile() DeviceProfile {
	return DeviceProfile{
		ID:     "galaxy-s24-ultra-a14",
		Name:   "Galaxy S24 Ultra (Android 14)",
		Status: "approved",
		Spec: DeviceProfileSpec{
			Brand:           "samsung",
			Manufacturer:    "samsung",
			Model:           "SM-S928B",
			Device:          "e3q",
			ProductName:     "e3qxxx",
			AndroidRelease:  "14",
			BuildID:         "UP1A.231005.007",
			Incremental:     "S928BXXU1AXBA",
			SecurityPatch:   "2025-09-01",
			SoCManufacturer: "Qualcomm",
			SoCModel:        "SM8650",
			Board:           "sun",
			Platform:        "pineapple",
			SerialCharset:   "alnum-upper",
			SerialLength:    11,
			MACPrefix:       "a4:50:46",
		},
	}
}

func TestDeviceProfileValidateAcceptsRealisticProfile(t *testing.T) {
	if err := validDeviceProfile().Validate(); err != nil {
		t.Fatalf("expected valid profile, got %v", err)
	}
}

// A space used to be refused outright. It is accepted now, but it never reaches
// the boot arguments - reDroid truncates a value there - so it has to come out
// of the identity file instead, and the profile has to declare that it needs an
// image that can apply one.
func TestSpacedValueGoesToTheIdentityFileAndNotTheCommandLine(t *testing.T) {
	profile := validDeviceProfile()
	profile.Spec.Model = "Pixel 8"

	if err := profile.Validate(); err != nil {
		t.Fatalf("a spaced model should validate now, got %v", err)
	}
	if !profile.Spec.RequiresIdentityLayer() {
		t.Fatal("a spaced model must require the identity layer")
	}
	for _, arg := range profile.Spec.Render() {
		if strings.Contains(arg, " ") {
			t.Errorf("boot argument carries a space: %q", arg)
		}
		if strings.HasPrefix(arg, "ro.product.model=") {
			t.Errorf("a model the command line cannot carry was rendered: %q", arg)
		}
	}
	if !strings.Contains(profile.Spec.IdentityFile(), "set ro.product.model=Pixel 8\n") {
		t.Fatalf("identity file missing the model:\n%s", profile.Spec.IdentityFile())
	}
}

// The build description is the one property with a space that does not force
// the image layer: its flavor is a space-free stand-in, and leaving reDroid's
// own value in place would leak "redroid_x86_64-userdebug ... test-keys".
func TestDescriptionFallsBackToFlavorWithoutTheLayer(t *testing.T) {
	profile := validDeviceProfile()

	if profile.Spec.RequiresIdentityLayer() {
		t.Fatal("a profile with no spaced values must not require the layer")
	}
	if !slices.Contains(
		profile.Spec.Render(),
		"ro.build.description=e3qxxx-user",
	) {
		t.Fatalf("render should carry the flavor stand-in: %#v", profile.Spec.Render())
	}
	want := "set ro.build.description=e3qxxx-user 14 UP1A.231005.007 S928BXXU1AXBA release-keys\n"
	if !strings.Contains(profile.Spec.IdentityFile(), want) {
		t.Fatalf("identity file missing the real description:\n%s",
			profile.Spec.IdentityFile())
	}
}

// ro.hardware has no space but still cannot ride the command line: that is
// where HAL module names get resolved, and overriding it there leaves
// surfaceflinger restarting forever.
func TestHardwareOnlyEverReachesTheIdentityFile(t *testing.T) {
	profile := validDeviceProfile()
	profile.Spec.Hardware = "shiba"

	if !profile.Spec.RequiresIdentityLayer() {
		t.Fatal("a profile setting ro.hardware must require the identity layer")
	}
	for _, arg := range profile.Spec.Render() {
		if strings.HasPrefix(arg, "ro.hardware") ||
			strings.HasPrefix(arg, "ro.boot.hardware") {
			t.Errorf("rendered a boot argument that cannot be set there: %q", arg)
		}
	}
	file := profile.Spec.IdentityFile()
	for _, want := range []string{
		"set ro.hardware=shiba\n",
		"set ro.boot.hardware=shiba\n",
	} {
		if !strings.Contains(file, want) {
			t.Errorf("identity file missing %q", want)
		}
	}
}

// The deletions are the other half of what only the image layer can do.
func TestIdentityFileDeletesEveryRedroidBootProperty(t *testing.T) {
	file := validDeviceProfile().Spec.IdentityFile()
	for _, name := range []string{
		"ro.boot.redroid_width",
		"ro.boot.redroid_height",
		"ro.boot.redroid_dpi",
		"ro.boot.redroid_fps",
		"ro.boot.redroid_gpu_mode",
		"ro.boot.redroid_gpu_node",
		"ro.boot.redroid_net_proxy_type",
		"ro.boot.redroid_net_ndns",
		"ro.boot.redroid_net_dns1",
	} {
		if !strings.Contains(file, "delete "+name+"\n") {
			t.Errorf("identity file does not delete %s", name)
		}
	}
	// Touching it at any phase breaks screen capture; the image refuses it too.
	if strings.Contains(file, "ro.hardware.gralloc") {
		t.Error("identity file must never mention ro.hardware.gralloc")
	}
}

// U+00A0 survives the parser and looks like a space in any UI, which makes it
// the obvious shortcut around the rule above. It is not a space, so a server
// comparing the model to "Pixel 8" sees a mismatch - a worse outcome than
// leaving the value alone.
func TestDeviceProfileRejectsNonBreakingSpace(t *testing.T) {
	profile := validDeviceProfile()
	profile.Spec.Model = "Pixel\u00a08" // U+00A0, not a space

	if err := profile.Validate(); err == nil {
		t.Fatal("expected a non-breaking space in the model to be rejected")
	}
}

func TestDeviceProfileRejectsFingerprintSeparatorsInFields(t *testing.T) {
	for _, mutate := range []func(*DeviceProfileSpec){
		func(spec *DeviceProfileSpec) { spec.Brand = "sam/sung" },
		func(spec *DeviceProfileSpec) { spec.Incremental = "S928B:1" },
	} {
		profile := validDeviceProfile()
		mutate(&profile.Spec)
		if err := profile.Validate(); err == nil {
			t.Fatal("expected / or : in a fingerprint field to be rejected")
		}
	}
}

func TestDeviceProfileRejectsBadPatchAndRelease(t *testing.T) {
	profile := validDeviceProfile()
	profile.Spec.SecurityPatch = "2025-9-1"
	if err := profile.Validate(); err == nil {
		t.Fatal("expected a malformed security patch to be rejected")
	}

	profile = validDeviceProfile()
	profile.Spec.AndroidRelease = "Android14"
	if err := profile.Validate(); err == nil {
		t.Fatal("expected a malformed android release to be rejected")
	}
}

func TestFingerprintFollowsAOSPLayout(t *testing.T) {
	got := validDeviceProfile().Spec.Fingerprint()
	want := "samsung/e3qxxx/e3q:14/UP1A.231005.007/S928BXXU1AXBA:user/release-keys"
	if got != want {
		t.Fatalf("fingerprint = %q, want %q", got, want)
	}
}

// Every namespace measured as still leaking on 2026-08-29 has to be covered,
// not just the base property: ro.product.system.model and friends stay readable
// and would otherwise still say redroid14_x86_64.
func TestRenderCoversEveryLeakingNamespace(t *testing.T) {
	args := validDeviceProfile().Spec.Render()

	for _, want := range []string{
		"ro.product.model=SM-S928B",
		"ro.product.system.model=SM-S928B",
		"ro.product.vendor.model=SM-S928B",
		"ro.product.odm.model=SM-S928B",
		"ro.product.product.model=SM-S928B",
		"ro.product.system_ext.model=SM-S928B",
		"ro.product.vendor_dlkm.model=SM-S928B",
		"ro.build.version.incremental=S928BXXU1AXBA",
		"ro.vendor_dlkm.build.version.incremental=S928BXXU1AXBA",
		"ro.bootimage.build.fingerprint=samsung/e3qxxx/e3q:14/UP1A.231005.007/S928BXXU1AXBA:user/release-keys",
		"ro.system.build.tags=release-keys",
		"ro.odm.build.type=user",
		"ro.build.version.security_patch=2025-09-01",
		"ro.build.flavor=e3qxxx-user",
		"ro.debuggable=0",
		"ro.soc.model=SM8650",
	} {
		if !slices.Contains(args, want) {
			t.Errorf("rendered args missing %q", want)
		}
	}
}

// Overriding ro.hardware was measured to leave surfaceflinger restarting
// forever: it selects HAL module names. Nothing this layer emits may touch it.
func TestRenderNeverTouchesFunctionalProperties(t *testing.T) {
	args := validDeviceProfile().Spec.Render()

	for _, arg := range args {
		name, _, _ := strings.Cut(arg, "=")
		switch {
		case name == "ro.hardware",
			strings.HasPrefix(name, "ro.hardware."),
			strings.HasPrefix(name, "ro.boot."),
			strings.HasPrefix(name, "androidboot."),
			name == "ro.product.cpu.abi",
			name == "ro.build.version.release",
			name == "ro.build.version.sdk":
			t.Errorf("rendered a functional property: %q", arg)
		}
	}
}

func TestRenderProducesNoValueWithASpace(t *testing.T) {
	for _, arg := range validDeviceProfile().Spec.Render() {
		if strings.Contains(arg, " ") {
			t.Errorf("rendered argument contains a space: %q", arg)
		}
	}
}

// The reconciler compares the container's Cmd element by element. A map
// iteration in Render would make every reconcile see a changed container.
func TestRenderIsDeterministic(t *testing.T) {
	first := validDeviceProfile().Spec.Render()
	for range 8 {
		if !slices.Equal(first, validDeviceProfile().Spec.Render()) {
			t.Fatal("Render is not deterministic")
		}
	}
}

func TestDeviationsDependOnWhetherTheImageCarriesTheLayer(t *testing.T) {
	spec := validDeviceProfile().Spec

	without := strings.Join(spec.Deviations(false), "\n")
	for _, want := range []string{
		"ro.build.description", "ro.hardware", "ro.boot.redroid_",
	} {
		if !strings.Contains(without, want) {
			t.Errorf("deviations without the layer should mention %q", want)
		}
	}

	// With the layer exactly one property is left, and it is the one that
	// cannot be removed: changing it took screencap from 10368016 bytes to 0.
	with := spec.Deviations(true)
	if len(with) != 1 || !strings.Contains(with[0], "ro.hardware.gralloc") {
		t.Fatalf("deviations with the layer = %#v", with)
	}
}
