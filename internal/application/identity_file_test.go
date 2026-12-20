package application

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func identitySpec(t *testing.T, dataRoot string) domain.InstanceExecutionSpec {
	t.Helper()
	path, err := domain.DataPath(dataRoot, "ins-identity")
	if err != nil {
		t.Fatalf("data path: %v", err)
	}
	return domain.InstanceExecutionSpec{
		InstanceID: "ins-identity",
		DataPath:   path,
		Device: &domain.DeviceAssignment{
			ProfileStatus: "approved",
			Profile: domain.DeviceProfileSpec{
				Brand:          "google",
				Manufacturer:   "Google",
				Model:          "Pixel 8",
				Device:         "shiba",
				ProductName:    "shiba",
				AndroidRelease: "14",
				BuildID:        "AP2A.240905.003",
				Incremental:    "12231197",
				SecurityPatch:  "2025-09-05",
				Hardware:       "shiba",
				SerialCharset:  "alnum-upper",
				SerialLength:   12,
			},
			Identity: domain.InstanceIdentity{
				AndroidID: "9d26c2a473530d9a",
			},
		},
	}
}

func TestWriteIdentityFileLandsWhereTheImageLooks(t *testing.T) {
	root := t.TempDir()
	spec := identitySpec(t, root)

	if err := WriteIdentityFile(spec, root); err != nil {
		t.Fatalf("WriteIdentityFile() error = %v", err)
	}
	path := filepath.Join(spec.DataPath, "local/redroid-cloud/identity.prop")
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read identity file: %v", err)
	}
	content := string(body)

	// The value the boot arguments physically cannot carry.
	if !strings.Contains(content, "set ro.product.model=Pixel 8\n") {
		t.Errorf("identity file missing the spaced model:\n%s", content)
	}
	if !strings.Contains(content, "set ro.hardware=shiba\n") {
		t.Errorf("identity file missing ro.hardware:\n%s", content)
	}
	if !strings.Contains(content, "delete ro.boot.redroid_width\n") {
		t.Errorf("identity file missing the deletions:\n%s", content)
	}
	// android_id is a secure setting, not a property; it must be emitted as a
	// late-applied "secure" directive rather than a set/delete.
	if !strings.Contains(content, "secure android_id 9d26c2a473530d9a\n") {
		t.Errorf("identity file missing the android_id secure directive:\n%s", content)
	}
	// Touching it at any phase breaks screen capture.
	if strings.Contains(content, "ro.hardware.gralloc") {
		t.Error("identity file must never mention ro.hardware.gralloc")
	}
}

// An instance that lost its profile must stop applying the old one, or it keeps
// claiming to be a device the catalog no longer says it is.
func TestWriteIdentityFileRemovesAStaleOne(t *testing.T) {
	root := t.TempDir()
	spec := identitySpec(t, root)
	if err := WriteIdentityFile(spec, root); err != nil {
		t.Fatalf("WriteIdentityFile() error = %v", err)
	}
	path := filepath.Join(spec.DataPath, "local/redroid-cloud/identity.prop")

	spec.Device = nil
	if err := WriteIdentityFile(spec, root); err != nil {
		t.Fatalf("WriteIdentityFile() error = %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("stale identity file survived: %v", err)
	}
	// Removing one that was never there is not a failure.
	if err := WriteIdentityFile(spec, root); err != nil {
		t.Fatalf("second removal error = %v", err)
	}
}

func TestWriteIdentityFileIsIdempotentAndLeavesNoTemporary(t *testing.T) {
	root := t.TempDir()
	spec := identitySpec(t, root)
	for range 3 {
		if err := WriteIdentityFile(spec, root); err != nil {
			t.Fatalf("WriteIdentityFile() error = %v", err)
		}
	}
	entries, err := os.ReadDir(
		filepath.Join(spec.DataPath, "local/redroid-cloud"),
	)
	if err != nil {
		t.Fatalf("read directory: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "identity.prop" {
		t.Fatalf("directory contents = %#v", entries)
	}
}

// The path is derived from the data root, never taken from the spec, so a spec
// naming somewhere else cannot make the Controller write outside the instance.
func TestWriteIdentityFileRefusesAMismatchedDataPath(t *testing.T) {
	root := t.TempDir()
	spec := identitySpec(t, root)
	spec.DataPath = filepath.Join(root, "somewhere-else")

	if err := WriteIdentityFile(spec, root); err == nil {
		t.Fatal("expected a mismatched data path to be refused")
	}
}
