package domain

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

var (
	ErrQuarantineConflict  = errors.New("quarantine reservation conflicts with existing state")
	ErrQuarantineNotFound  = errors.New("quarantine reservation not found")
	ErrQuarantineState     = errors.New("quarantine state does not allow this action")
	ErrNoQuarantineCleanup = errors.New("no quarantine cleanup is due")
	ErrQuarantineLeaseLost = errors.New("quarantine cleanup lease is not owned by this worker")
)

type QuarantineStatus string

const (
	QuarantineReserved QuarantineStatus = "reserved"
	QuarantineMoved    QuarantineStatus = "moved"
	QuarantineCleaning QuarantineStatus = "cleaning"
	QuarantineCleaned  QuarantineStatus = "cleaned"
	QuarantineFailed   QuarantineStatus = "failed"
)

type QuarantineInput struct {
	ID             string
	OperationID    string
	InstanceID     string
	SourceDataPath string
	QuarantineRoot string
	ProjectID      int
	RetentionUntil time.Time
	CreatedAt      time.Time
}

type Quarantine struct {
	ID                   string
	OperationID          string
	InstanceID           string
	SourceDataPath       string
	QuarantinePath       string
	ProjectID            int
	ReplacementProjectID int
	Status               QuarantineStatus
	RetentionUntil       time.Time
	CreatedAt            time.Time
	CleanupAttempt       int
	CleanupMaxAttempts   int
	CleanupClaimCount    int
	CleanupLeaseUntil    time.Time
	Reused               bool
}

func (input QuarantineInput) Validate() error {
	for name, value := range map[string]string{
		"quarantine ID": input.ID,
		"operation ID":  input.OperationID,
		"instance ID":   input.InstanceID,
	} {
		if !safeIdentifier.MatchString(value) {
			return fmt.Errorf("%s is invalid", name)
		}
	}
	if input.ProjectID <= 0 {
		return errors.New("quarantine project ID is invalid")
	}
	if input.CreatedAt.IsZero() || !input.RetentionUntil.After(input.CreatedAt) {
		return errors.New("quarantine retention window is invalid")
	}
	expectedSource, err := DataPath(
		filepath.Dir(filepath.Dir(input.SourceDataPath)),
		input.InstanceID,
	)
	if err != nil || filepath.Clean(input.SourceDataPath) != expectedSource {
		return errors.New("quarantine source data path is invalid")
	}
	if _, err := QuarantinePath(
		input.QuarantineRoot,
		input.InstanceID,
		input.OperationID,
	); err != nil {
		return err
	}
	return nil
}

func QuarantinePath(root, instanceID, operationID string) (string, error) {
	if !safeIdentifier.MatchString(instanceID) ||
		strings.Contains(instanceID, "..") ||
		!safeIdentifier.MatchString(operationID) ||
		strings.Contains(operationID, "..") {
		return "", errors.New("quarantine identity is unsafe")
	}
	cleanRoot := filepath.Clean(root)
	if !filepath.IsAbs(cleanRoot) || cleanRoot == string(filepath.Separator) {
		return "", errors.New("quarantine root must be an absolute non-root path")
	}
	result := filepath.Join(cleanRoot, instanceID, operationID)
	relative, err := filepath.Rel(cleanRoot, result)
	if err != nil || relative == ".." ||
		strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return "", errors.New("quarantine path escapes configured root")
	}
	return result, nil
}
