package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) LoadInstanceExecutionSpec(
	ctx context.Context,
	instanceID string,
) (domain.InstanceExecutionSpec, error) {
	var spec domain.InstanceExecutionSpec
	var bootProfileJSON string
	var proxyConfigJSON string
	var deviceStatus string
	var deviceSpecJSON string
	var identity domain.InstanceIdentity
	err := r.db.QueryRowContext(ctx, `
		SELECT
			instances.id,
			instances.logical_serial,
			images.id,
			images.image_digest,
			images.status,
			COALESCE(
			  instances.boot_profile_json,
			  resource_profiles.boot_profile_json
			),
			resource_profiles.status,
			CASE
			  WHEN proxy_profiles.id IS NULL THEN ''
			  WHEN proxy_profiles.enabled = 1 THEN 'enabled'
			  ELSE 'disabled'
			END,
			COALESCE(proxy_profiles.mode, 'none'),
			COALESCE(proxy_profiles.config_json, '{}'),
			instances.publish,
			allocations.data_path,
			allocations.adb_port,
			allocations.project_id,
			COALESCE(allocations.container_ip, ''),
			COALESCE(instances.cpu_millicores, resource_profiles.cpu_millicores),
			COALESCE(instances.memory_bytes, resource_profiles.memory_bytes),
			COALESCE(
			  instances.memory_swap_bytes,
			  resource_profiles.memory_swap_bytes
			),
			COALESCE(instances.pids_limit, resource_profiles.pids_limit),
			COALESCE(instances.disk_bytes, resource_profiles.disk_bytes),
			COALESCE(instances.inode_limit, resource_profiles.inode_limit),
			COALESCE(device_profiles.status, ''),
			COALESCE(device_profiles.spec_json, ''),
			COALESCE(instance_identities.serial, ''),
			COALESCE(instance_identities.wifi_mac, ''),
			COALESCE(instance_identities.bluetooth_mac, ''),
			COALESCE(instance_identities.android_id, ''),
			COALESCE(instance_identities.advertising_id, '')
		FROM instances
		JOIN allocations
		  ON allocations.instance_id = instances.id
		 AND allocations.released_at IS NULL
		JOIN images ON images.id = instances.image_id
		JOIN resource_profiles
		  ON resource_profiles.id = instances.resource_profile_id
		LEFT JOIN proxy_profiles
		  ON proxy_profiles.id = instances.proxy_profile_id
		LEFT JOIN device_profiles
		  ON device_profiles.id = instances.device_profile_id
		LEFT JOIN instance_identities
		  ON instance_identities.instance_id = instances.id
		WHERE instances.id = ?
	`, instanceID).Scan(
		&spec.InstanceID,
		&spec.LogicalSerial,
		&spec.ImageID,
		&spec.ImageDigest,
		&spec.ImageStatus,
		&bootProfileJSON,
		&spec.ResourceStatus,
		&spec.ProxyStatus,
		&spec.ProxyMode,
		&proxyConfigJSON,
		&spec.Publish,
		&spec.DataPath,
		&spec.ADBPort,
		&spec.ProjectID,
		&spec.ContainerIP,
		&spec.CPUMillicores,
		&spec.MemoryBytes,
		&spec.MemorySwapBytes,
		&spec.PidsLimit,
		&spec.DiskBytes,
		&spec.InodeLimit,
		&deviceStatus,
		&deviceSpecJSON,
		&identity.Serial,
		&identity.WiFiMAC,
		&identity.BluetoothMAC,
		&identity.AndroidID,
		&identity.AdvertisingID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.InstanceExecutionSpec{}, domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return domain.InstanceExecutionSpec{}, fmt.Errorf(
			"load instance execution spec: %w",
			err,
		)
	}
	if err := decodeBootProfile(bootProfileJSON, &spec.Boot); err != nil {
		return domain.InstanceExecutionSpec{}, err
	}
	if err := decodeStrictJSON(
		proxyConfigJSON,
		&spec.ProxyConfig,
		"proxy config",
	); err != nil {
		return domain.InstanceExecutionSpec{}, err
	}
	// A profile without a derived identity, or the reverse, is not a spec that
	// can be turned into a container: refusing here beats booting an instance
	// that is half one device and half another.
	if (deviceSpecJSON == "") != (identity.Serial == "") {
		return domain.InstanceExecutionSpec{}, fmt.Errorf(
			"%w: instance has a device profile without an identity, or the reverse",
			domain.ErrInvalidExecutionSpec,
		)
	}
	if deviceSpecJSON != "" {
		assignment := domain.DeviceAssignment{
			ProfileStatus: deviceStatus,
			Identity:      identity,
		}
		if err := decodeStrictJSON(
			deviceSpecJSON,
			&assignment.Profile,
			"device profile",
		); err != nil {
			return domain.InstanceExecutionSpec{}, err
		}
		assignment.Identity.InstanceID = spec.InstanceID
		spec.Device = &assignment
	}
	return spec, nil
}

func decodeBootProfile(body string, target *domain.BootProfile) error {
	return decodeStrictJSON(body, target, "boot profile")
}

func decodeStrictJSON(body string, target any, label string) error {
	decoder := json.NewDecoder(bytes.NewBufferString(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("%w: decode %s: %v", domain.ErrInvalidExecutionSpec, label, err)
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return fmt.Errorf(
			"%w: %s has trailing content",
			domain.ErrInvalidExecutionSpec,
			label,
		)
	}
	return nil
}
