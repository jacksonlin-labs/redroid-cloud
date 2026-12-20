package application

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

// IdentityFileName is where the image's post-fs-data hook looks. The path is
// inside /data, which is the instance's bind mount, so the Controller can write
// it straight from the host - no ADB, and no image rebuild per profile.
const identityRelativePath = "local/redroid-cloud/identity.prop"

// WriteIdentityFile puts the profile's identity file in place for the next
// boot, or removes a stale one.
//
// It runs in the create step. A plain start never touches /data, so the file
// written at create survives a stop/start cycle; and every path that does touch
// /data - create, reconfigure, and the reset that quarantines it - runs create
// again. Doing it here rather than at start also keeps a spec load, and its
// failure modes, off the hot path.
func WriteIdentityFile(spec domain.InstanceExecutionSpec, dataRoot string) error {
	expected, err := domain.DataPath(dataRoot, spec.InstanceID)
	if err != nil {
		return err
	}
	if filepath.Clean(spec.DataPath) != expected {
		return fmt.Errorf(
			"%w: data path does not match allocated instance path",
			domain.ErrInvalidExecutionSpec,
		)
	}
	path := filepath.Join(expected, identityRelativePath)

	if spec.Device == nil {
		// An instance that lost its profile must not keep applying the old one.
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("remove stale identity file: %w", err)
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("create identity directory: %w", err)
	}
	// Written whole rather than in place: a half-written file would be read by
	// init as a truncated set of directives, and the instance would boot as
	// something between two devices.
	temporary := path + ".new"
	if err := os.WriteFile(
		temporary,
		[]byte(spec.Device.IdentityFile()),
		0o644,
	); err != nil {
		return fmt.Errorf("write identity file: %w", err)
	}
	if err := os.Rename(temporary, path); err != nil {
		return fmt.Errorf("install identity file: %w", err)
	}
	return nil
}
