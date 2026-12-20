package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func TestCatalogUpsertAndSnapshotAreAudited(t *testing.T) {
	db := migratedDatabase(t)
	repository := NewRepository(db)
	now := time.Now().UTC()
	image := domain.ImageCatalogEntry{
		ID:             "android-14",
		Name:           "Android 14 Pilot",
		AndroidRelease: "14",
		APILevel:       34,
		ImageDigest:    "redroid/redroid@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		Architecture:   "amd64",
		Status:         "approved",
	}
	resource := domain.ResourceProfile{
		ID: "standard", Name: "Medium Phone", CPUMillicores: 2000, MemoryBytes: 2147483648,
		MemorySwapBytes: 2147483648, PidsLimit: 4096,
		DiskBytes: 10737418240, InodeLimit: 1000000, Status: "approved",
		BootProfile: domain.BootProfile{
			Width: 1080, Height: 2400, DPI: 420, FPS: 60, GPUMode: "guest",
		},
	}
	proxy := domain.ProxyProfile{
		ID: "none", Mode: "none", Status: "enabled",
	}
	if err := repository.UpsertImage(context.Background(), image, now); err != nil {
		t.Fatalf("UpsertImage() error = %v", err)
	}
	if err := repository.UpsertResourceProfile(
		context.Background(), resource, now,
	); err != nil {
		t.Fatalf("UpsertResourceProfile() error = %v", err)
	}
	if err := repository.UpsertProxyProfile(
		context.Background(), proxy, now,
	); err != nil {
		t.Fatalf("UpsertProxyProfile() error = %v", err)
	}
	catalog, err := repository.Catalog(context.Background())
	if err != nil {
		t.Fatalf("Catalog() error = %v", err)
	}
	if len(catalog.Images) != 1 ||
		len(catalog.ResourceProfiles) < 6 ||
		len(catalog.ProxyProfiles) != 1 ||
		catalog.Images[0].ImageDigest != image.ImageDigest {
		t.Fatalf("catalog = %#v", catalog)
	}
	foundResource := false
	for _, item := range catalog.ResourceProfiles {
		if item.ID == resource.ID && item.BootProfile == resource.BootProfile {
			foundResource = true
			break
		}
	}
	if !foundResource {
		t.Fatalf("catalog does not contain saved hardware profile: %#v", catalog)
	}
	if catalog.Images[0].Name != image.Name {
		t.Fatalf("saved image name = %q", catalog.Images[0].Name)
	}
	var audits int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM audit_events WHERE action = 'catalog.upserted'",
	).Scan(&audits); err != nil {
		t.Fatalf("count catalog audits: %v", err)
	}
	if audits != 3 {
		t.Fatalf("catalog audit count = %d", audits)
	}
	proxy.Status = "disabled"
	if err := repository.UpsertProxyProfile(
		context.Background(), proxy, now.Add(time.Second),
	); err != nil {
		t.Fatalf("disable proxy profile: %v", err)
	}
	var legacyStatus string
	var enabled int
	if err := db.QueryRow(
		"SELECT status, enabled FROM proxy_profiles WHERE id = ?",
		proxy.ID,
	).Scan(&legacyStatus, &enabled); err != nil {
		t.Fatalf("load persisted proxy state: %v", err)
	}
	if legacyStatus != "blocked" || enabled != 0 {
		t.Fatalf("persisted proxy state = %q, %d", legacyStatus, enabled)
	}
	proxy.Status = "enabled"
	if err := repository.UpsertProxyProfile(
		context.Background(), proxy, now.Add(2*time.Second),
	); err != nil {
		t.Fatalf("re-enable proxy profile: %v", err)
	}
	reservation, err := repository.ReserveCreate(
		context.Background(),
		reservationInput("catalog-lock", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	image.Name = "Android 14 稳定版"
	if err := repository.UpsertImage(
		context.Background(), image, now.Add(time.Second),
	); err != nil {
		t.Fatalf("rename referenced image: %v", err)
	}
	resource.Name = "Medium Phone Updated"
	if err := repository.UpsertResourceProfile(
		context.Background(), resource, now.Add(time.Second),
	); err != nil {
		t.Fatalf("rename referenced hardware profile: %v", err)
	}
	image.ImageDigest = "redroid/redroid@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	if err := repository.UpsertImage(
		context.Background(), image, now.Add(time.Second),
	); !errors.Is(err, domain.ErrCatalogInUse) {
		t.Fatalf("material image update error = %v", err)
	}
	image.ImageDigest = catalog.Images[0].ImageDigest
	image.Status = "deprecated"
	if err := repository.UpsertImage(
		context.Background(), image, now.Add(2*time.Second),
	); err != nil {
		t.Fatalf("status-only image update error = %v", err)
	}
	spec, err := repository.LoadInstanceExecutionSpec(
		context.Background(), reservation.InstanceID,
	)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if err := spec.Validate("/srv/redroid/instances"); err != nil {
		t.Fatalf("deprecated active spec became inoperable: %v", err)
	}
}

func TestCatalogImageDeleteRequiresNoInstanceReferences(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	ctx := context.Background()
	now := time.Now().UTC()

	_, err := repository.ReserveCreate(
		ctx,
		reservationInput("catalog-delete-lock", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	catalog, err := repository.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog() error = %v", err)
	}
	var references int
	for _, image := range catalog.Images {
		if image.ID == "android-14" {
			references = image.InstanceCount
		}
	}
	if references != 1 {
		t.Fatalf("android-14 instanceCount = %d, want 1", references)
	}
	if err := repository.DeleteImage(ctx, "android-14", now); !errors.Is(err, domain.ErrCatalogInUse) {
		t.Fatalf("DeleteImage() active reference error = %v", err)
	}

	unused := domain.ImageCatalogEntry{
		ID:             "android-15-unused",
		AndroidRelease: "15",
		APILevel:       35,
		ImageDigest:    "redroid/redroid@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		Architecture:   "amd64",
		Status:         "approved",
	}
	if err := repository.UpsertImage(ctx, unused, now.Add(time.Second)); err != nil {
		t.Fatalf("UpsertImage() unused error = %v", err)
	}
	if err := repository.DeleteImage(ctx, unused.ID, now.Add(2*time.Second)); err != nil {
		t.Fatalf("DeleteImage() error = %v", err)
	}
	catalog, err = repository.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog() after delete error = %v", err)
	}
	for _, image := range catalog.Images {
		if image.ID == unused.ID {
			t.Fatalf("deleted image remains in catalog: %#v", image)
		}
	}
	var audits int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM audit_events WHERE action = 'catalog.deleted' AND target_id = ?",
		unused.ID,
	).Scan(&audits); err != nil {
		t.Fatalf("count delete audit: %v", err)
	}
	if audits != 1 {
		t.Fatalf("catalog delete audit count = %d", audits)
	}
}

// A hardware profile is only deletable once nothing live claims it: an
// instance reads its CPU, memory and boot settings back through the profile
// except where an operator overrode them.
func TestResourceProfileDeleteRequiresNoInstanceReferences(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	ctx := context.Background()
	now := time.Now().UTC()

	if _, err := repository.ReserveCreate(
		ctx,
		reservationInput("spec-delete-lock", 56000, 56000, 20000, 20000),
	); err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}
	if err := repository.DeleteResourceProfile(
		ctx, "standard", now,
	); !errors.Is(err, domain.ErrCatalogInUse) {
		t.Fatalf("DeleteResourceProfile() active reference error = %v", err)
	}
	if err := repository.DeleteResourceProfile(
		ctx, "no-such-profile", now,
	); !errors.Is(err, domain.ErrCatalogNotFound) {
		t.Fatalf("DeleteResourceProfile() missing profile error = %v", err)
	}

	unused := domain.ResourceProfile{
		ID: "spare-phone", Name: "Spare Phone", CPUMillicores: 1000,
		MemoryBytes: 2147483648, MemorySwapBytes: 2147483648, PidsLimit: 2048,
		DiskBytes: 10737418240, InodeLimit: 1000000, Status: "approved",
		BootProfile: domain.BootProfile{
			Width: 1080, Height: 2400, DPI: 420, FPS: 60, GPUMode: "guest",
		},
	}
	if err := repository.UpsertResourceProfile(ctx, unused, now); err != nil {
		t.Fatalf("UpsertResourceProfile() error = %v", err)
	}
	if err := repository.DeleteResourceProfile(
		ctx, unused.ID, now.Add(time.Second),
	); err != nil {
		t.Fatalf("DeleteResourceProfile() error = %v", err)
	}
	catalog, err := repository.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog() after delete error = %v", err)
	}
	for _, profile := range catalog.ResourceProfiles {
		if profile.ID == unused.ID {
			t.Fatalf("deleted hardware profile remains in catalog: %#v", profile)
		}
	}
	var audits int
	if err := db.QueryRow(
		`SELECT COUNT(*) FROM audit_events
		 WHERE action = 'catalog.deleted' AND target_type = 'resource_profile'
		   AND target_id = ?`,
		unused.ID,
	).Scan(&audits); err != nil {
		t.Fatalf("count delete audit: %v", err)
	}
	if audits != 1 {
		t.Fatalf("hardware profile delete audit count = %d", audits)
	}
}

func TestResourceProfileMaterialUpdatePinsReferencingInstances(t *testing.T) {
	db := migratedDatabase(t)
	seedApprovedCatalog(t, db)
	repository := NewRepository(db)
	ctx := context.Background()
	now := time.Now().UTC()

	existing, err := repository.ReserveCreate(
		ctx,
		reservationInput("profile-pin", 56000, 56000, 20000, 20000),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() error = %v", err)
	}

	updated := domain.ResourceProfile{
		ID: "standard", Name: "Medium Phone", CPUMillicores: 2000,
		MemoryBytes: 4294967296, MemorySwapBytes: 4294967296, PidsLimit: 4096,
		DiskBytes: 10737418240, InodeLimit: 1000000, Status: "approved",
		BootProfile: domain.BootProfile{
			Width: 1080, Height: 2400, DPI: 420, FPS: 60, GPUMode: "guest",
		},
	}
	if err := repository.UpsertResourceProfile(ctx, updated, now); err != nil {
		t.Fatalf("UpsertResourceProfile() in-use error = %v", err)
	}

	spec, err := repository.LoadInstanceExecutionSpec(ctx, existing.InstanceID)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() error = %v", err)
	}
	if spec.MemoryBytes != 2147483648 {
		t.Fatalf("existing instance memory = %d, want pinned 2147483648", spec.MemoryBytes)
	}

	var pinnedMemory int64
	if err := db.QueryRow(
		"SELECT memory_bytes FROM instances WHERE id = ?",
		existing.InstanceID,
	).Scan(&pinnedMemory); err != nil {
		t.Fatalf("load pinned instance memory: %v", err)
	}
	if pinnedMemory != 2147483648 {
		t.Fatalf("pinned instance memory_bytes = %d, want 2147483648", pinnedMemory)
	}

	catalog, err := repository.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog() error = %v", err)
	}
	found := false
	for _, profile := range catalog.ResourceProfiles {
		if profile.ID != "standard" {
			continue
		}
		found = true
		if profile.MemoryBytes != 4294967296 {
			t.Fatalf("catalog memory = %d, want 4294967296", profile.MemoryBytes)
		}
	}
	if !found {
		t.Fatal("standard profile missing from catalog")
	}

	created, err := repository.ReserveCreate(
		ctx,
		reservationInput("profile-pin-new", 56001, 56001, 20001, 20001),
	)
	if err != nil {
		t.Fatalf("ReserveCreate() new instance error = %v", err)
	}
	newSpec, err := repository.LoadInstanceExecutionSpec(ctx, created.InstanceID)
	if err != nil {
		t.Fatalf("LoadInstanceExecutionSpec() new instance error = %v", err)
	}
	if newSpec.MemoryBytes != 4294967296 {
		t.Fatalf("new instance memory = %d, want template 4294967296", newSpec.MemoryBytes)
	}
}
