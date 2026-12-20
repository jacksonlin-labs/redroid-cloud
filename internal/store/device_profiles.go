package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) UpsertDeviceProfile(
	ctx context.Context,
	profile domain.DeviceProfile,
	now time.Time,
) error {
	if err := profile.Validate(); err != nil {
		return err
	}
	spec, err := json.Marshal(profile.Spec)
	if err != nil {
		return fmt.Errorf("encode device profile spec: %w", err)
	}
	return r.upsertCatalog(
		ctx,
		profile.ID,
		"device_profile",
		now,
		func(tx *sql.Tx) error {
			var currentSpec string
			err := tx.QueryRowContext(ctx,
				"SELECT spec_json FROM device_profiles WHERE id = ?",
				profile.ID,
			).Scan(&currentSpec)
			if err == nil && currentSpec != string(spec) {
				references, countErr := catalogReferences(
					ctx, tx, "device_profile_id", profile.ID,
				)
				if countErr != nil {
					return countErr
				}
				// An instance's identity is derived from the profile it was
				// created with. Rewriting the profile under a live instance
				// would silently change the device it has been presenting.
				if references > 0 {
					return domain.ErrCatalogInUse
				}
			} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("load current device profile: %w", err)
			}
			stamp := now.UTC().Format(timeLayout)
			_, err = tx.ExecContext(ctx, `
				INSERT INTO device_profiles(
					id, name, spec_json, status, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					name = excluded.name,
					spec_json = excluded.spec_json,
					status = excluded.status,
					updated_at = excluded.updated_at
			`, profile.ID, profile.Name, string(spec), profile.Status,
				stamp, stamp)
			return err
		},
	)
}

func (r *Repository) DeviceProfile(
	ctx context.Context,
	id string,
) (domain.DeviceProfile, error) {
	var profile domain.DeviceProfile
	var spec string
	err := r.db.QueryRowContext(ctx, `
		SELECT id, COALESCE(NULLIF(name, ''), id), spec_json, status
		FROM device_profiles WHERE id = ?
	`, id).Scan(&profile.ID, &profile.Name, &spec, &profile.Status)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.DeviceProfile{}, domain.ErrCatalogNotFound
	}
	if err != nil {
		return domain.DeviceProfile{}, fmt.Errorf("load device profile: %w", err)
	}
	if err := json.Unmarshal([]byte(spec), &profile.Spec); err != nil {
		return domain.DeviceProfile{}, fmt.Errorf(
			"decode device profile spec: %w", err,
		)
	}
	return profile, nil
}

// EnsureInstanceIdentity derives the instance's identifiers the first time it
// is asked and returns the stored row every time after. The derivation is
// deterministic, so this is not a cache: it is the guarantee that a rebuild
// reproduces the same device rather than minting a new one.
func (r *Repository) EnsureInstanceIdentity(
	ctx context.Context,
	instanceID string,
	profile domain.DeviceProfile,
	now time.Time,
) (domain.InstanceIdentity, error) {
	existing, err := r.InstanceIdentity(ctx, instanceID)
	if err == nil {
		if existing.ProfileID != profile.ID {
			return domain.InstanceIdentity{}, fmt.Errorf(
				"instance %s already carries device profile %s",
				instanceID,
				existing.ProfileID,
			)
		}
		return existing, nil
	}
	if !errors.Is(err, domain.ErrCatalogNotFound) {
		return domain.InstanceIdentity{}, err
	}
	seed, err := domain.NewIdentitySeed()
	if err != nil {
		return domain.InstanceIdentity{}, err
	}
	identity, err := domain.DeriveIdentity(instanceID, profile, seed)
	if err != nil {
		return domain.InstanceIdentity{}, err
	}
	stamp := now.UTC().Format(timeLayout)
	if _, err := r.db.ExecContext(ctx, `
		INSERT INTO instance_identities(
			instance_id, profile_id, seed, serial, wifi_mac, bluetooth_mac,
			android_id, advertising_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(instance_id) DO NOTHING
	`,
		identity.InstanceID, identity.ProfileID, identity.Seed,
		identity.Serial, identity.WiFiMAC, identity.BluetoothMAC,
		identity.AndroidID, identity.AdvertisingID, stamp, stamp,
	); err != nil {
		return domain.InstanceIdentity{}, fmt.Errorf(
			"insert instance identity: %w", err,
		)
	}
	// DO NOTHING means another writer won the race; the stored row is the
	// authority either way.
	return r.InstanceIdentity(ctx, instanceID)
}

func (r *Repository) InstanceIdentity(
	ctx context.Context,
	instanceID string,
) (domain.InstanceIdentity, error) {
	var identity domain.InstanceIdentity
	err := r.db.QueryRowContext(ctx, `
		SELECT instance_id, profile_id, seed, serial, wifi_mac, bluetooth_mac,
		       android_id, advertising_id
		FROM instance_identities WHERE instance_id = ?
	`, instanceID).Scan(
		&identity.InstanceID, &identity.ProfileID, &identity.Seed,
		&identity.Serial, &identity.WiFiMAC, &identity.BluetoothMAC,
		&identity.AndroidID, &identity.AdvertisingID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.InstanceIdentity{}, domain.ErrCatalogNotFound
	}
	if err != nil {
		return domain.InstanceIdentity{}, fmt.Errorf(
			"load instance identity: %w", err,
		)
	}
	return identity, nil
}

func (r *Repository) deviceProfiles(
	ctx context.Context,
) ([]domain.DeviceProfile, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, COALESCE(NULLIF(name, ''), id), spec_json, status
		FROM device_profiles ORDER BY id
	`)
	if err != nil {
		return nil, fmt.Errorf("query device profiles: %w", err)
	}
	defer rows.Close()
	var profiles []domain.DeviceProfile
	for rows.Next() {
		var profile domain.DeviceProfile
		var spec string
		if err := rows.Scan(
			&profile.ID, &profile.Name, &spec, &profile.Status,
		); err != nil {
			return nil, fmt.Errorf("scan device profile: %w", err)
		}
		if err := json.Unmarshal([]byte(spec), &profile.Spec); err != nil {
			return nil, fmt.Errorf("decode device profile: %w", err)
		}
		profiles = append(profiles, profile)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate device profiles: %w", err)
	}
	return profiles, nil
}

// loadDeviceProfileTx resolves the profile before the instance row is written.
// Order matters: leaving it to the foreign key would surface a missing profile
// as a constraint failure, which the caller reports as an allocation conflict.
func loadDeviceProfileTx(
	ctx context.Context,
	tx *sql.Tx,
	profileID string,
) (domain.DeviceProfile, error) {
	var profile domain.DeviceProfile
	var spec string
	err := tx.QueryRowContext(ctx,
		"SELECT id, spec_json, status FROM device_profiles WHERE id = ?",
		profileID,
	).Scan(&profile.ID, &spec, &profile.Status)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.DeviceProfile{}, domain.ErrCatalogNotFound
	}
	if err != nil {
		return domain.DeviceProfile{}, fmt.Errorf("load device profile: %w", err)
	}
	if err := json.Unmarshal([]byte(spec), &profile.Spec); err != nil {
		return domain.DeviceProfile{}, fmt.Errorf(
			"decode device profile spec: %w", err,
		)
	}
	return profile, nil
}

// insertDerivedIdentity mints an instance's identifiers inside the transaction
// that creates the instance, so the two can never disagree about whether a
// device profile is in force.
func insertDerivedIdentity(
	ctx context.Context,
	tx *sql.Tx,
	instanceID string,
	profile domain.DeviceProfile,
	stamp string,
) error {
	seed, err := domain.NewIdentitySeed()
	if err != nil {
		return err
	}
	identity, err := domain.DeriveIdentity(instanceID, profile, seed)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO instance_identities(
			instance_id, profile_id, seed, serial, wifi_mac, bluetooth_mac,
			android_id, advertising_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		identity.InstanceID, identity.ProfileID, identity.Seed,
		identity.Serial, identity.WiFiMAC, identity.BluetoothMAC,
		identity.AndroidID, identity.AdvertisingID, stamp, stamp,
	); err != nil {
		return fmt.Errorf("insert instance identity: %w", err)
	}
	return nil
}

// scannedDeviceIdentity collects the identity columns both instance readers
// select. The columns COALESCE to empty rather than NULL, so an instance
// without a profile scans cleanly and simply produces no identity.
type scannedDeviceIdentity struct {
	profileID     string
	serial        string
	wifiMAC       string
	bluetoothMAC  string
	androidID     string
	advertisingID string
}

func (device scannedDeviceIdentity) applyTo(view *domain.InstanceView) {
	view.DeviceProfileID = device.profileID
	if device.serial == "" {
		return
	}
	view.DeviceIdentity = &domain.DeviceIdentityView{
		Serial:        device.serial,
		WiFiMAC:       device.wifiMAC,
		BluetoothMAC:  device.bluetoothMAC,
		AndroidID:     device.androidID,
		AdvertisingID: device.advertisingID,
	}
}

// assertDeviceProfileMatchesImage refuses a profile whose Android release
// disagrees with the image's. The renderer deliberately never overrides
// ro.build.version.release - that property has to keep describing the Android
// actually running - so a mismatch here would produce an instance whose model
// and whose version tell different stories, which is exactly the kind of
// self-contradiction a profile is supposed to remove.
func assertDeviceProfileMatchesImage(
	ctx context.Context,
	tx *sql.Tx,
	profile domain.DeviceProfile,
	imageID string,
) error {
	var release string
	var identityLayer bool
	err := tx.QueryRowContext(ctx,
		"SELECT android_release, has_identity_layer FROM images WHERE id = ?",
		imageID,
	).Scan(&release, &identityLayer)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrCatalogNotFound
	}
	if err != nil {
		return fmt.Errorf("load image release: %w", err)
	}
	if !sameAndroidRelease(release, profile.Spec.AndroidRelease) {
		return fmt.Errorf(
			"%w: profile %s claims Android %s, image %s is Android %s",
			domain.ErrDeviceProfileIncompatible,
			profile.ID,
			profile.Spec.AndroidRelease,
			imageID,
			release,
		)
	}
	// Refusing beats degrading. A profile whose values the boot arguments
	// cannot carry would otherwise boot an instance that is half the device it
	// claims to be, and the half that leaked would be the half nobody checked.
	if profile.Spec.RequiresIdentityLayer() && !identityLayer {
		return fmt.Errorf(
			"%w: profile %s needs the identity layer, image %s does not carry it",
			domain.ErrDeviceProfileIncompatible,
			profile.ID,
			imageID,
		)
	}
	return nil
}

// sameAndroidRelease compares on the major version only: the catalog stores
// "14" where a real device may report "14.0.0", and both describe the same
// Android.
func sameAndroidRelease(left, right string) bool {
	major := func(value string) string {
		if index := strings.Index(value, "."); index >= 0 {
			return value[:index]
		}
		return value
	}
	return major(strings.TrimSpace(left)) == major(strings.TrimSpace(right))
}
