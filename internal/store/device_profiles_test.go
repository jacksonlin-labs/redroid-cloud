package store

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func storeTestProfile() domain.DeviceProfile {
	return domain.DeviceProfile{
		ID:     "galaxy-s24-ultra-a14",
		Name:   "Galaxy S24 Ultra",
		Status: "approved",
		Spec: domain.DeviceProfileSpec{
			Brand:          "samsung",
			Manufacturer:   "samsung",
			Model:          "SM-S928B",
			Device:         "e3q",
			ProductName:    "e3qxxx",
			AndroidRelease: "14",
			BuildID:        "UP1A.231005.007",
			Incremental:    "S928BXXU1AXBA",
			SecurityPatch:  "2025-09-01",
			SerialCharset:  "alnum-upper",
			SerialLength:   11,
			MACPrefix:      "a4:50:46",
		},
	}
}

// The migration ships profiles blocked on purpose, so nothing can boot with an
// unreviewed fingerprint by default.
func TestSeededDeviceProfilesShipBlocked(t *testing.T) {
	repository := NewRepository(migratedDatabase(t))
	catalog, err := repository.Catalog(context.Background())
	if err != nil {
		t.Fatalf("Catalog() error = %v", err)
	}
	if len(catalog.DeviceProfiles) == 0 {
		t.Fatal("expected the migration to seed device profiles")
	}
	for _, profile := range catalog.DeviceProfiles {
		if profile.Status != "blocked" {
			t.Errorf("seeded profile %s ships as %q, want blocked",
				profile.ID, profile.Status)
		}
		if err := profile.Validate(); err != nil {
			t.Errorf("seeded profile %s does not validate: %v", profile.ID, err)
		}
	}
}

func TestUpsertDeviceProfileRoundTrips(t *testing.T) {
	repository := NewRepository(migratedDatabase(t))
	profile := storeTestProfile()

	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	loaded, err := repository.DeviceProfile(
		context.Background(), profile.ID,
	)
	if err != nil {
		t.Fatalf("DeviceProfile() error = %v", err)
	}
	if loaded.Spec != profile.Spec || loaded.Status != profile.Status {
		t.Fatalf("loaded = %#v", loaded)
	}
	if _, err := repository.DeviceProfile(
		context.Background(), "nope",
	); !errors.Is(err, domain.ErrCatalogNotFound) {
		t.Fatalf("missing profile error = %v", err)
	}
}

// Rewriting a profile under a live instance would silently change the device
// that instance has been presenting, so it is refused the same way the other
// catalogs refuse it.
func TestUpsertDeviceProfileRefusesToRewriteOneInUse(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	now := time.Now().UTC()
	profile := storeTestProfile()
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, now,
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}

	input := reservationInput("device", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = profile.ID
	if _, err := repository.ReserveCreate(context.Background(), input); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}

	changed := profile
	changed.Spec.Model = "SM-S921B"
	if err := repository.UpsertDeviceProfile(
		context.Background(), changed, now,
	); !errors.Is(err, domain.ErrCatalogInUse) {
		t.Fatalf("rewrite while in use error = %v", err)
	}

	// Renaming is not a material change and must stay allowed.
	renamed := profile
	renamed.Name = "Galaxy S24 Ultra (verified)"
	if err := repository.UpsertDeviceProfile(
		context.Background(), renamed, now,
	); err != nil {
		t.Fatalf("rename while in use error = %v", err)
	}
}

// Creating an instance with a profile has to mint its identity in the same
// transaction: an instance that exists without one would boot with reDroid's
// serial while the console claimed it had a profile.
func TestReserveCreateDerivesTheIdentityWithTheInstance(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	profile := storeTestProfile()
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	input := reservationInput("identity", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = profile.ID

	reservation, err := repository.ReserveCreate(context.Background(), input)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	identity, err := repository.InstanceIdentity(
		context.Background(), reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("InstanceIdentity() error = %v", err)
	}
	if identity.ProfileID != profile.ID {
		t.Errorf("identity profile = %q", identity.ProfileID)
	}
	if len(identity.Serial) != profile.Spec.SerialLength {
		t.Errorf("serial = %q", identity.Serial)
	}
	// The Android-visible serial is the device's; logical_serial stays the
	// platform's own handle on the instance.
	if identity.Serial == reservation.LogicalSerial {
		t.Error("the derived serial should not be the platform's logical serial")
	}

	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(), reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.Device == nil {
		t.Fatal("execution spec carries no device assignment")
	}
	if spec.Device.Profile != profile.Spec ||
		spec.Device.Identity.Serial != identity.Serial ||
		spec.Device.ProfileStatus != "approved" {
		t.Fatalf("device assignment = %#v", spec.Device)
	}
	if err := spec.Validate("/srv/redroid/instances"); err != nil {
		t.Fatalf("execution spec Validate() error = %v", err)
	}
}

// Reloading is not re-deriving. Whatever a rebuild does to the container, the
// identity has to come back out of the database unchanged.
func TestInstanceIdentitySurvivesReload(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	profile := storeTestProfile()
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	input := reservationInput("stable", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = profile.ID
	reservation, err := repository.ReserveCreate(context.Background(), input)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}

	first, err := repository.LoadInstanceExecutionSpec(
		context.Background(), reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	for range 3 {
		again, err := repository.LoadInstanceExecutionSpec(
			context.Background(), reservation.InstanceID,
		)
		if err != nil {
			t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
		}
		if again.Device.Identity.Serial != first.Device.Identity.Serial ||
			again.Device.Identity.WiFiMAC != first.Device.Identity.WiFiMAC ||
			again.Device.Identity.AndroidID != first.Device.Identity.AndroidID {
			t.Fatal("identity changed between loads")
		}
	}

	// EnsureInstanceIdentity has to return the stored row rather than mint a
	// second one.
	ensured, err := repository.EnsureInstanceIdentity(
		context.Background(), reservation.InstanceID, profile,
		time.Now().UTC(),
	)
	if err != nil {
		t.Fatalf("EnsureInstanceIdentity() error = %v", err)
	}
	if ensured.Serial != first.Device.Identity.Serial {
		t.Fatal("EnsureInstanceIdentity minted a new identity")
	}
}

func TestReserveCreateRejectsAnUnknownDeviceProfile(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	input := reservationInput("unknown", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = "does-not-exist"

	if _, err := repository.ReserveCreate(
		context.Background(), input,
	); !errors.Is(err, domain.ErrCatalogNotFound) {
		t.Fatalf("unknown device profile error = %v", err)
	}
	if countRows(t, db, "instances") != 0 {
		t.Error("a rejected creation left an instance behind")
	}
}

// An instance without a profile has to load exactly as it did before profiles
// existed.
func TestExecutionSpecHasNoDeviceWithoutAProfile(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("plain", 56000, 56009, 20000, 20009),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(), reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.Device != nil {
		t.Fatalf("device assignment = %#v, want nil", spec.Device)
	}
}

// The console reads the instance, not the identity table, so both instance
// readers have to carry the profile and the derived identifiers.
func TestInstanceViewsCarryTheDeviceIdentity(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	profile := storeTestProfile()
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	withProfile := reservationInput("viewed", 56000, 56009, 20000, 20009)
	withProfile.Spec.DeviceProfileID = profile.ID
	reservation, err := repository.ReserveCreate(
		context.Background(), withProfile,
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	plain := reservationInput("bare", 56010, 56019, 20010, 20019)
	bare, err := repository.ReserveCreate(context.Background(), plain)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}

	detail, err := repository.GetInstance(
		context.Background(), reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("InstanceView() error = %v", err)
	}
	if detail.DeviceProfileID != profile.ID || detail.DeviceIdentity == nil {
		t.Fatalf("detail view = %#v", detail)
	}
	if detail.DeviceIdentity.Serial == "" ||
		detail.DeviceIdentity.AndroidID == "" ||
		detail.DeviceIdentity.WiFiMAC == "" {
		t.Fatalf("detail identity = %#v", detail.DeviceIdentity)
	}

	bareView, err := repository.GetInstance(
		context.Background(), bare.InstanceID,
	)
	if err != nil {
		t.Fatalf("InstanceView() error = %v", err)
	}
	if bareView.DeviceProfileID != "" || bareView.DeviceIdentity != nil {
		t.Fatalf("an instance without a profile reported one: %#v", bareView)
	}

	list, err := repository.ListInstances(context.Background())
	if err != nil {
		t.Fatalf("ListInstances() error = %v", err)
	}
	var seen int
	for _, view := range list {
		switch view.ID {
		case reservation.InstanceID:
			seen++
			if view.DeviceIdentity == nil ||
				view.DeviceIdentity.Serial != detail.DeviceIdentity.Serial {
				t.Errorf("list view lost the identity: %#v", view.DeviceIdentity)
			}
		case bare.InstanceID:
			seen++
			if view.DeviceIdentity != nil {
				t.Errorf("list view invented an identity: %#v", view.DeviceIdentity)
			}
		}
	}
	if seen != 2 {
		t.Fatalf("expected both instances in the list, saw %d", seen)
	}
}

// The renderer never overrides ro.build.version.release, so a profile claiming
// a different Android than the image would leave the instance telling two
// different stories about itself.
func TestReserveCreateRejectsAProfileFromAnotherAndroidRelease(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	profile := storeTestProfile()
	profile.Spec.AndroidRelease = "15"
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	input := reservationInput("mismatch", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = profile.ID

	_, err := repository.ReserveCreate(context.Background(), input)
	if !errors.Is(err, domain.ErrDeviceProfileIncompatible) {
		t.Fatalf("mismatched release error = %v", err)
	}
	if countRows(t, db, "instances") != 0 {
		t.Error("a rejected creation left an instance behind")
	}
}

// The catalog stores "14" where a device may report "14.0.0"; both describe the
// same Android, so the check compares major versions.
func TestReserveCreateAcceptsAPatchLevelReleaseDifference(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	profile := storeTestProfile()
	profile.Spec.AndroidRelease = "14.0.0"
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	input := reservationInput("patchlevel", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = profile.ID

	if _, err := repository.ReserveCreate(context.Background(), input); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
}

// Refusing beats degrading. A profile the boot arguments cannot express would
// otherwise boot an instance that is half the device it claims to be, and the
// half that leaked would be the half nobody checked.
func TestReserveCreateRefusesAProfileNeedingAnAbsentIdentityLayer(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	profile := storeTestProfile()
	profile.Spec.Model = "Pixel 8" // only the identity layer can carry this
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	input := reservationInput("nolayer", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = profile.ID

	_, err := repository.ReserveCreate(context.Background(), input)
	if !errors.Is(err, domain.ErrDeviceProfileIncompatible) {
		t.Fatalf("missing identity layer error = %v", err)
	}
	if countRows(t, db, "instances") != 0 {
		t.Error("a rejected creation left an instance behind")
	}
}

func TestReserveCreateAcceptsASpacedProfileOnAnIdentityImage(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	if _, err := db.Exec(
		"UPDATE images SET has_identity_layer = 1 WHERE id = 'android-14'",
	); err != nil {
		t.Fatalf("mark image: %v", err)
	}
	repository := NewRepository(db)
	profile := storeTestProfile()
	profile.Spec.Model = "Pixel 8"
	profile.Spec.Hardware = "shiba"
	if err := repository.UpsertDeviceProfile(
		context.Background(), profile, time.Now().UTC(),
	); err != nil {
		t.Fatalf("UpsertDeviceProfile() error = %v", err)
	}
	input := reservationInput("withlayer", 56000, 56009, 20000, 20009)
	input.Spec.DeviceProfileID = profile.ID

	reservation, err := repository.ReserveCreate(context.Background(), input)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(), reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.Device == nil || spec.Device.Profile.Model != "Pixel 8" {
		t.Fatalf("device assignment = %#v", spec.Device)
	}
}

// The flag cannot be inferred from a digest, and flipping it under a live
// instance would change what the identity file is allowed to promise about a
// machine already running.
func TestImageIdentityLayerFlagRoundTripsAndIsMaterial(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	catalog, err := repository.Catalog(context.Background())
	if err != nil {
		t.Fatalf("Catalog() error = %v", err)
	}
	for _, image := range catalog.Images {
		if image.HasIdentityLayer {
			t.Errorf("image %s defaults to carrying the layer", image.ID)
		}
	}

	now := time.Now().UTC()
	entry := domain.ImageCatalogEntry{
		ID:             "android-14-identity",
		Name:           "Android 14 identity",
		AndroidRelease: "14",
		APILevel:       34,
		ImageDigest: "redroid-cloud/redroid@sha256:" +
			"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		Architecture:     "amd64",
		HasIdentityLayer: true,
		Status:           "approved",
	}
	if err := repository.UpsertImage(context.Background(), entry, now); err != nil {
		t.Fatalf("UpsertImage() error = %v", err)
	}
	catalog, err = repository.Catalog(context.Background())
	if err != nil {
		t.Fatalf("Catalog() error = %v", err)
	}
	var found bool
	for _, image := range catalog.Images {
		if image.ID != entry.ID {
			continue
		}
		found = true
		if !image.HasIdentityLayer {
			t.Error("the identity layer flag did not round trip")
		}
	}
	if !found {
		t.Fatal("the upserted image is missing from the catalog")
	}
}

// The seeded Pixel profile is the worked example of the two-layer path: every
// model in it has a space, so it exercises the split rather than describing it.
func TestSeededPixelProfileNeedsTheIdentityLayer(t *testing.T) {
	repository := NewRepository(migratedDatabase(t))
	profile, err := repository.DeviceProfile(
		context.Background(), "pixel-8-a14",
	)
	if err != nil {
		t.Fatalf("DeviceProfile() error = %v", err)
	}
	if err := profile.Validate(); err != nil {
		t.Fatalf("the seeded Pixel profile does not validate: %v", err)
	}
	if profile.Status != "blocked" {
		t.Errorf("seeded profile ships as %q, want blocked", profile.Status)
	}
	if !profile.Spec.RequiresIdentityLayer() {
		t.Fatal("a Pixel profile must require the identity layer")
	}
	for _, arg := range profile.Spec.Render() {
		if strings.Contains(arg, " ") {
			t.Errorf("boot argument carries a space: %q", arg)
		}
	}
	file := profile.Spec.IdentityFile()
	for _, want := range []string{
		"set ro.product.model=Pixel 8\n",
		"set ro.soc.model=Tensor G3\n",
		"set ro.hardware=shiba\n",
	} {
		if !strings.Contains(file, want) {
			t.Errorf("identity file missing %q", want)
		}
	}
}
