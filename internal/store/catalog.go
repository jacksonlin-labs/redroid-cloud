package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// images.boot_profile_json remains populated for rollback compatibility.
// New execution specs read the selected hardware profile instead.
const legacyImageBootProfileJSON = `{"width":1080,"height":2400,"dpi":420,"fps":60,"gpuMode":"guest"}`

func (r *Repository) UpsertImage(
	ctx context.Context,
	entry domain.ImageCatalogEntry,
	now time.Time,
) error {
	if entry.Name == "" {
		entry.Name = entry.ID
	}
	if err := entry.Validate(); err != nil {
		return err
	}
	return r.upsertCatalog(ctx, entry.ID, "image", now, func(tx *sql.Tx) error {
		var current domain.ImageCatalogEntry
		err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(NULLIF(name, ''), id), android_release, api_level, image_digest, architecture,
			       COALESCE(minimum_kernel, ''), has_identity_layer, status
			FROM images WHERE id = ?
		`, entry.ID).Scan(
			&current.Name, &current.AndroidRelease, &current.APILevel, &current.ImageDigest,
			&current.Architecture, &current.MinimumKernel,
			&current.HasIdentityLayer, &current.Status,
		)
		if err == nil {
			current.ID = entry.ID
			references, countErr := catalogReferences(
				ctx, tx, "image_id", entry.ID,
			)
			if countErr != nil {
				return countErr
			}
			if references > 0 && imageMaterialChanged(current, entry) {
				return domain.ErrCatalogInUse
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("load current image: %w", err)
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO images(
				id, name, android_release, api_level, image_digest, architecture,
				minimum_kernel, has_identity_layer, boot_profile_json, status,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				name = excluded.name,
				android_release = excluded.android_release,
				api_level = excluded.api_level,
				image_digest = excluded.image_digest,
				architecture = excluded.architecture,
				minimum_kernel = excluded.minimum_kernel,
				has_identity_layer = excluded.has_identity_layer,
				status = excluded.status,
				updated_at = excluded.updated_at
		`,
			entry.ID, entry.Name, entry.AndroidRelease, entry.APILevel, entry.ImageDigest,
			entry.Architecture, entry.MinimumKernel, entry.HasIdentityLayer,
			legacyImageBootProfileJSON, entry.Status,
			now.UTC().Format(timeLayout), now.UTC().Format(timeLayout),
		)
		return err
	})
}

// UpsertResourceProfile writes a hardware template. Instances keep only the
// profile id at create time and read CPU, memory, disk and boot settings back
// through COALESCE; that is a lookup, not a lock. If phones already point at
// this id and the numbers are about to change, pin the current values onto any
// NULL instance columns first so existing devices stay on the spec they were
// already using. New instances then pick up the updated template. Delete is
// still blocked while a live instance references the id, because execution
// specs join through resource_profiles.
func (r *Repository) UpsertResourceProfile(
	ctx context.Context,
	profile domain.ResourceProfile,
	now time.Time,
) error {
	if profile.Name == "" {
		profile.Name = profile.ID
	}
	if err := profile.Validate(); err != nil {
		return err
	}
	boot, err := json.Marshal(profile.BootProfile)
	if err != nil {
		return fmt.Errorf("encode hardware boot profile: %w", err)
	}
	return r.upsertCatalog(ctx, profile.ID, "resource_profile", now, func(tx *sql.Tx) error {
		var current domain.ResourceProfile
		var currentBoot string
		err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(NULLIF(name, ''), id), cpu_millicores, memory_bytes, memory_swap_bytes,
			       pids_limit, disk_bytes, inode_limit, boot_profile_json, status
			FROM resource_profiles WHERE id = ?
		`, profile.ID).Scan(
			&current.Name, &current.CPUMillicores, &current.MemoryBytes,
			&current.MemorySwapBytes, &current.PidsLimit,
			&current.DiskBytes, &current.InodeLimit, &currentBoot, &current.Status,
		)
		if err == nil {
			current.ID = profile.ID
			if decodeErr := json.Unmarshal([]byte(currentBoot), &current.BootProfile); decodeErr != nil {
				return fmt.Errorf("decode current hardware boot profile: %w", decodeErr)
			}
			current.Status = profile.Status
			current.Name = profile.Name
			if current != profile {
				if pinErr := pinResourceProfileDefaults(
					ctx, tx, profile.ID, current, currentBoot,
				); pinErr != nil {
					return pinErr
				}
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("load current resource profile: %w", err)
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO resource_profiles(
				id, name, cpu_millicores, memory_bytes, memory_swap_bytes,
				pids_limit, disk_bytes, inode_limit, boot_profile_json,
				status, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				name = excluded.name,
				cpu_millicores = excluded.cpu_millicores,
				memory_bytes = excluded.memory_bytes,
				memory_swap_bytes = excluded.memory_swap_bytes,
				pids_limit = excluded.pids_limit,
				disk_bytes = excluded.disk_bytes,
				inode_limit = excluded.inode_limit,
				boot_profile_json = excluded.boot_profile_json,
				status = excluded.status,
				updated_at = excluded.updated_at
		`,
			profile.ID, profile.Name, profile.CPUMillicores, profile.MemoryBytes,
			profile.MemorySwapBytes, profile.PidsLimit, profile.DiskBytes,
			profile.InodeLimit, string(boot), profile.Status, now.UTC().Format(timeLayout),
			now.UTC().Format(timeLayout),
		)
		return err
	})
}

func (r *Repository) UpsertProxyProfile(
	ctx context.Context,
	profile domain.ProxyProfile,
	now time.Time,
) error {
	if err := profile.Validate(); err != nil {
		return err
	}
	config, err := json.Marshal(profile.Config)
	if err != nil {
		return fmt.Errorf("encode proxy config: %w", err)
	}
	legacyStatus := "blocked"
	if profile.Status == "enabled" {
		legacyStatus = "approved"
	}
	return r.upsertCatalog(ctx, profile.ID, "proxy_profile", now, func(tx *sql.Tx) error {
		var current domain.ProxyProfile
		var currentConfig string
		err := tx.QueryRowContext(ctx, `
			SELECT name, mode, config_json,
			       CASE enabled WHEN 1 THEN 'enabled' ELSE 'disabled' END
			FROM proxy_profiles WHERE id = ?
		`, profile.ID).Scan(
			&current.Name, &current.Mode, &currentConfig, &current.Status,
		)
		if err == nil {
			current.ID = profile.ID
			if decodeErr := json.Unmarshal([]byte(currentConfig), &current.Config); decodeErr != nil {
				return fmt.Errorf("decode current proxy config: %w", decodeErr)
			}
			references, countErr := catalogReferences(
				ctx, tx, "proxy_profile_id", profile.ID,
			)
			if countErr != nil {
				return countErr
			}
			if references > 0 && proxyMaterialChanged(current, profile) {
				return domain.ErrCatalogInUse
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("load current proxy profile: %w", err)
		}
		name := strings.TrimSpace(profile.Name)
		if name == "" {
			name = profile.ID
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO proxy_profiles(
				id, name, mode, config_json, secret_reference,
				status, enabled, created_at, updated_at
			) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				name = excluded.name,
				mode = excluded.mode,
				config_json = excluded.config_json,
				secret_reference = NULL,
				status = excluded.status,
				enabled = excluded.enabled,
				updated_at = excluded.updated_at
		`,
			profile.ID, name, profile.Mode, string(config),
			legacyStatus,
			profile.Status == "enabled",
			now.UTC().Format(timeLayout), now.UTC().Format(timeLayout),
		)
		return err
	})
}

func imageMaterialChanged(
	current domain.ImageCatalogEntry,
	next domain.ImageCatalogEntry,
) bool {
	return current.ID != next.ID ||
		current.AndroidRelease != next.AndroidRelease ||
		current.APILevel != next.APILevel ||
		current.ImageDigest != next.ImageDigest ||
		current.Architecture != next.Architecture ||
		current.MinimumKernel != next.MinimumKernel ||
		// Flipping this under a live instance would change what the identity
		// file is allowed to promise about a machine already running.
		current.HasIdentityLayer != next.HasIdentityLayer
}

func proxyMaterialChanged(
	current domain.ProxyProfile,
	next domain.ProxyProfile,
) bool {
	current.Status = next.Status
	return current.ID != next.ID ||
		current.Mode != next.Mode ||
		!reflect.DeepEqual(current.Config, next.Config)
}

func pinResourceProfileDefaults(
	ctx context.Context,
	tx *sql.Tx,
	profileID string,
	current domain.ResourceProfile,
	bootJSON string,
) error {
	_, err := tx.ExecContext(ctx, `
		UPDATE instances SET
			cpu_millicores = COALESCE(cpu_millicores, ?),
			memory_bytes = COALESCE(memory_bytes, ?),
			memory_swap_bytes = COALESCE(memory_swap_bytes, ?),
			pids_limit = COALESCE(pids_limit, ?),
			disk_bytes = COALESCE(disk_bytes, ?),
			inode_limit = COALESCE(inode_limit, ?),
			boot_profile_json = COALESCE(boot_profile_json, ?)
		WHERE observed_state != 'deleted' AND resource_profile_id = ?
	`,
		current.CPUMillicores, current.MemoryBytes, current.MemorySwapBytes,
		current.PidsLimit, current.DiskBytes, current.InodeLimit,
		bootJSON, profileID,
	)
	if err != nil {
		return fmt.Errorf("pin referenced instance hardware: %w", err)
	}
	return nil
}

func catalogReferences(
	ctx context.Context,
	tx *sql.Tx,
	column string,
	id string,
) (int, error) {
	allowed := map[string]bool{
		"image_id":            true,
		"resource_profile_id": true,
		"proxy_profile_id":    true,
		"device_profile_id":   true,
	}
	if !allowed[column] {
		return 0, errors.New("unsupported catalog reference column")
	}
	var count int
	if err := tx.QueryRowContext(
		ctx,
		"SELECT COUNT(*) FROM instances WHERE observed_state != 'deleted' AND "+
			column+" = ?",
		id,
	).Scan(&count); err != nil {
		return 0, fmt.Errorf("count catalog references: %w", err)
	}
	return count, nil
}

func (r *Repository) Catalog(ctx context.Context) (domain.CatalogSnapshot, error) {
	var result domain.CatalogSnapshot
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, COALESCE(NULLIF(name, ''), id), android_release, api_level, image_digest, architecture,
		       COALESCE(minimum_kernel, ''), has_identity_layer, status,
		       (SELECT COUNT(*) FROM instances WHERE image_id = images.id)
		FROM images ORDER BY id
	`)
	if err != nil {
		return result, fmt.Errorf("query images: %w", err)
	}
	for rows.Next() {
		var entry domain.ImageCatalogEntry
		if err := rows.Scan(
			&entry.ID, &entry.Name, &entry.AndroidRelease, &entry.APILevel, &entry.ImageDigest,
			&entry.Architecture, &entry.MinimumKernel, &entry.HasIdentityLayer,
			&entry.Status, &entry.InstanceCount,
		); err != nil {
			rows.Close()
			return result, fmt.Errorf("scan image: %w", err)
		}
		result.Images = append(result.Images, entry)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return result, fmt.Errorf("iterate images: %w", err)
	}
	if err := rows.Close(); err != nil {
		return result, fmt.Errorf("close images: %w", err)
	}
	rows, err = r.db.QueryContext(ctx, `
		SELECT id, COALESCE(NULLIF(name, ''), id), cpu_millicores, memory_bytes, memory_swap_bytes,
		       pids_limit, disk_bytes, inode_limit, boot_profile_json, status
		FROM resource_profiles ORDER BY id
	`)
	if err != nil {
		return result, fmt.Errorf("query resource profiles: %w", err)
	}
	for rows.Next() {
		var profile domain.ResourceProfile
		var boot []byte
		if err := rows.Scan(
			&profile.ID, &profile.Name, &profile.CPUMillicores, &profile.MemoryBytes,
			&profile.MemorySwapBytes, &profile.PidsLimit, &profile.DiskBytes,
			&profile.InodeLimit, &boot, &profile.Status,
		); err != nil {
			rows.Close()
			return result, fmt.Errorf("scan resource profile: %w", err)
		}
		if err := json.Unmarshal(boot, &profile.BootProfile); err != nil {
			rows.Close()
			return result, fmt.Errorf("decode hardware boot profile: %w", err)
		}
		result.ResourceProfiles = append(result.ResourceProfiles, profile)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return result, fmt.Errorf("iterate resource profiles: %w", err)
	}
	if err := rows.Close(); err != nil {
		return result, fmt.Errorf("close resource profiles: %w", err)
	}
	rows, err = r.db.QueryContext(ctx, `
		SELECT id, COALESCE(NULLIF(name, ''), id), mode, config_json,
		       CASE enabled WHEN 1 THEN 'enabled' ELSE 'disabled' END
		FROM proxy_profiles ORDER BY id
	`)
	if err != nil {
		return result, fmt.Errorf("query proxy profiles: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var profile domain.ProxyProfile
		var config string
		if err := rows.Scan(
			&profile.ID, &profile.Name, &profile.Mode, &config, &profile.Status,
		); err != nil {
			return result, fmt.Errorf("scan proxy profile: %w", err)
		}
		if err := json.Unmarshal([]byte(config), &profile.Config); err != nil {
			return result, fmt.Errorf("decode proxy profile: %w", err)
		}
		result.ProxyProfiles = append(result.ProxyProfiles, profile)
	}
	if err := rows.Err(); err != nil {
		return result, fmt.Errorf("iterate proxy profiles: %w", err)
	}
	if result.DeviceProfiles, err = r.deviceProfiles(ctx); err != nil {
		return result, err
	}
	return result, nil
}

// DeleteProxyProfile removes a network profile nothing is using.
//
// The reference check is the whole point: an instance whose profile vanished
// would be routed by a rule the router can no longer render, and the router
// fails closed - the instance would simply stop reaching the network, with
// nothing in the console explaining why.
func (r *Repository) DeleteProxyProfile(
	ctx context.Context,
	id string,
	now time.Time,
) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin proxy profile delete: %w", err)
	}
	defer tx.Rollback()
	references, err := catalogReferences(ctx, tx, "proxy_profile_id", id)
	if err != nil {
		return err
	}
	if references > 0 {
		return domain.ErrCatalogInUse
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM proxy_profiles WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("delete proxy profile: %w", err)
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("read proxy profile delete result: %w", err)
	}
	if deleted == 0 {
		return domain.ErrCatalogNotFound
	}
	event, err := json.Marshal(auditEvent(ctx, map[string]any{}))
	if err != nil {
		return fmt.Errorf("encode proxy profile delete audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller-api", "api")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, 'catalog.deleted', 'proxy_profile', ?, 'accepted', ?, ?, ?)
	`, identity.Actor, id, string(event), now.UTC().Format(timeLayout), identity.Source); err != nil {
		return fmt.Errorf("insert proxy profile delete audit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit proxy profile delete: %w", err)
	}
	return nil
}

// DeleteResourceProfile removes a hardware profile no live instance is using.
//
// An instance keeps its own copy of the hardware numbers only where an
// operator overrode them; everything else is read back through the profile, so
// a profile that vanished under a running instance would leave its CPU, memory
// and boot settings unresolvable. Deleted instances do not count - they are
// never purged, and counting them would make every profile that was ever used
// undeletable forever.
func (r *Repository) DeleteResourceProfile(
	ctx context.Context,
	id string,
	now time.Time,
) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin resource profile delete: %w", err)
	}
	defer tx.Rollback()
	references, err := catalogReferences(ctx, tx, "resource_profile_id", id)
	if err != nil {
		return err
	}
	if references > 0 {
		return domain.ErrCatalogInUse
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM resource_profiles WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("delete resource profile: %w", err)
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("read resource profile delete result: %w", err)
	}
	if deleted == 0 {
		return domain.ErrCatalogNotFound
	}
	event, err := json.Marshal(auditEvent(ctx, map[string]any{}))
	if err != nil {
		return fmt.Errorf("encode resource profile delete audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller-api", "api")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, 'catalog.deleted', 'resource_profile', ?, 'accepted', ?, ?, ?)
	`, identity.Actor, id, string(event), now.UTC().Format(timeLayout), identity.Source); err != nil {
		return fmt.Errorf("insert resource profile delete audit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit resource profile delete: %w", err)
	}
	return nil
}

func (r *Repository) DeleteImage(
	ctx context.Context,
	id string,
	now time.Time,
) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin catalog image delete: %w", err)
	}
	defer tx.Rollback()
	var references int
	if err := tx.QueryRowContext(
		ctx,
		"SELECT COUNT(*) FROM instances WHERE image_id = ?",
		id,
	).Scan(&references); err != nil {
		return fmt.Errorf("count image references: %w", err)
	}
	if references > 0 {
		return domain.ErrCatalogInUse
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM images WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("delete catalog image: %w", err)
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("read catalog image delete result: %w", err)
	}
	if deleted == 0 {
		return domain.ErrCatalogNotFound
	}
	event, err := json.Marshal(auditEvent(ctx, map[string]any{}))
	if err != nil {
		return fmt.Errorf("encode catalog delete audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller-api", "api")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, 'catalog.deleted', 'image', ?, 'accepted', ?, ?, ?)
	`, identity.Actor, id, string(event), now.UTC().Format(timeLayout), identity.Source); err != nil {
		return fmt.Errorf("insert catalog delete audit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit catalog image delete: %w", err)
	}
	return nil
}

func (r *Repository) upsertCatalog(
	ctx context.Context,
	id string,
	targetType string,
	now time.Time,
	mutate func(*sql.Tx) error,
) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin catalog upsert: %w", err)
	}
	defer tx.Rollback()
	if err := mutate(tx); err != nil {
		return fmt.Errorf("upsert %s: %w", targetType, err)
	}
	event, err := json.Marshal(auditEvent(ctx, map[string]any{}))
	if err != nil {
		return fmt.Errorf("encode catalog audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller-api", "api")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, 'catalog.upserted', ?, ?, 'accepted', ?, ?, ?)
	`,
		identity.Actor,
		targetType,
		id,
		string(event),
		now.UTC().Format(timeLayout),
		identity.Source,
	); err != nil {
		return fmt.Errorf("insert catalog audit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit catalog upsert: %w", err)
	}
	return nil
}
