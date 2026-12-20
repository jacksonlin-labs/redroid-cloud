package domain

import (
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var safeIdentifier = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

const maxDisplayNameRunes = 80

var (
	ErrIdempotencyConflict   = errors.New("idempotency key already used for a different request")
	ErrCatalogNotApproved    = errors.New("catalog entry is missing or not approved")
	ErrCatalogNotFound       = errors.New("catalog entry not found")
	ErrCatalogInUse          = errors.New("catalog entry is referenced by an instance")
	ErrImageAlreadyCataloged = errors.New("local image is imported into the catalog")
	ErrCapacityExhausted     = errors.New("allocation pool exhausted")
	ErrAllocationConflict    = errors.New("allocation conflicts with an existing reservation")
	// ErrDeviceProfileIncompatible reports a device profile whose Android
	// release disagrees with the image's. ro.build.version.release keeps
	// describing the Android that is actually running, so a profile claiming a
	// different one would contradict itself the moment an app read both.
	ErrDeviceProfileIncompatible = errors.New(
		"device profile does not match the image's Android release",
	)
)

func ValidIdentifier(value string) bool {
	return safeIdentifier.MatchString(value)
}

func ValidateDisplayName(value string) error {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return errors.New("display name is required")
	}
	if utf8.RuneCountInString(trimmed) > maxDisplayNameRunes {
		return fmt.Errorf("display name exceeds %d characters", maxDisplayNameRunes)
	}
	for _, char := range trimmed {
		if unicode.IsControl(char) {
			return errors.New("display name contains a control character")
		}
	}
	return nil
}

func DefaultInstanceDisplayName(imageID, instanceID string) string {
	label := strings.TrimSpace(imageID)
	if label == "" {
		label = "Android instance"
	} else {
		parts := strings.FieldsFunc(label, func(char rune) bool {
			return char == '-' || char == '_' || char == '.' || char == ':' || char == '/'
		})
		for index, part := range parts {
			if part == "android" {
				parts[index] = "Android"
			} else if part != "" {
				parts[index] = strings.ToUpper(part[:1]) + part[1:]
			}
		}
		label = strings.Join(parts, " ")
	}
	suffix := strings.TrimPrefix(instanceID, "ins-")
	if len(suffix) > 8 {
		suffix = suffix[:8]
	}
	if suffix == "" {
		return label
	}
	return label + " · " + suffix
}

type CreateSpec struct {
	DisplayName       string `json:"displayName,omitempty"`
	ImageID           string `json:"imageId"`
	ResourceProfileID string `json:"resourceProfileId"`
	ProxyProfileID    string `json:"proxyProfileId,omitempty"`
	// DeviceProfileID is optional. Empty means the instance keeps reDroid's own
	// identity, which is what every instance created so far has.
	DeviceProfileID string `json:"deviceProfileId,omitempty"`
	Publish         bool   `json:"publish,omitempty"`
}

type AllocationPolicy struct {
	ADBPortMin   int
	ADBPortMax   int
	ProjectIDMin int
	ProjectIDMax int
	DataRoot     string
	Capacity     CapacityPolicy
	Network      InstanceNetworkPolicy
}

type CapacityPolicy struct {
	Enabled              bool
	CPUMillicores        int64
	MemoryBytes          int64
	Pids                 int64
	DiskBytes            int64
	Inodes               int64
	ReserveCPUMillicores int64
	ReserveMemoryBytes   int64
	ReservePids          int64
	ReserveDiskBytes     int64
	ReserveInodes        int64
}

type CapacityExceededError struct {
	Resource  string
	Used      int64
	Candidate int64
	Usable    int64
}

func (err *CapacityExceededError) Error() string {
	return fmt.Sprintf(
		"%s capacity exceeded: used=%d candidate=%d usable=%d",
		err.Resource,
		err.Used,
		err.Candidate,
		err.Usable,
	)
}

func (err *CapacityExceededError) Unwrap() error {
	return ErrCapacityExhausted
}

type ReservationInput struct {
	IdempotencyKey string
	RequestHash    string
	InstanceID     string
	OperationID    string
	LogicalSerial  string
	Spec           CreateSpec
	Policy         AllocationPolicy
	Lease          *LeaseInput
	CreatedAt      time.Time
}

type Reservation struct {
	InstanceID    string `json:"instanceId"`
	DisplayName   string `json:"displayName"`
	OperationID   string `json:"operationId"`
	LogicalSerial string `json:"logicalSerial"`
	ADBPort       int    `json:"adbPort"`
	DataPath      string `json:"dataPath"`
	ProjectID     int    `json:"projectId"`
	// Not part of the API response: the address is an internal allocation the
	// host proxy router routes on, and adding it to ProvisionResult would
	// change a contract that api/openapi.yaml pins.
	ContainerIP string `json:"-"`
	Reused      bool   `json:"reused"`
}

func (input ReservationInput) Validate() error {
	for name, value := range map[string]string{
		"idempotency key":     input.IdempotencyKey,
		"request hash":        input.RequestHash,
		"instance ID":         input.InstanceID,
		"operation ID":        input.OperationID,
		"logical serial":      input.LogicalSerial,
		"image ID":            input.Spec.ImageID,
		"resource profile ID": input.Spec.ResourceProfileID,
	} {
		if !safeIdentifier.MatchString(value) {
			return fmt.Errorf("%s is invalid", name)
		}
	}
	if input.Spec.ProxyProfileID != "" &&
		!safeIdentifier.MatchString(input.Spec.ProxyProfileID) {
		return errors.New("proxy profile ID is invalid")
	}
	if input.Spec.DeviceProfileID != "" &&
		!safeIdentifier.MatchString(input.Spec.DeviceProfileID) {
		return errors.New("device profile ID is invalid")
	}
	if input.Spec.DisplayName != "" {
		if err := ValidateDisplayName(input.Spec.DisplayName); err != nil {
			return err
		}
	}
	if input.Policy.ADBPortMin < 1024 ||
		input.Policy.ADBPortMax > 65535 ||
		input.Policy.ADBPortMin > input.Policy.ADBPortMax {
		return errors.New("ADB port pool is invalid")
	}
	if input.Policy.ProjectIDMin < 1 ||
		input.Policy.ProjectIDMin > input.Policy.ProjectIDMax {
		return errors.New("project ID pool is invalid")
	}
	if err := input.Policy.Capacity.Validate(); err != nil {
		return err
	}
	if err := input.Policy.Network.Validate(); err != nil {
		return err
	}
	cleanRoot := filepath.Clean(input.Policy.DataRoot)
	if !filepath.IsAbs(cleanRoot) || cleanRoot == string(filepath.Separator) {
		return errors.New("data root must be an absolute non-root path")
	}
	if input.CreatedAt.IsZero() {
		return errors.New("created timestamp is required")
	}
	if input.Lease != nil {
		if input.Lease.InstanceID != input.InstanceID ||
			!input.Lease.CreatedAt.Equal(input.CreatedAt) {
			return errors.New("reservation lease identity is invalid")
		}
		if err := input.Lease.Validate(); err != nil {
			return err
		}
	}
	return nil
}

func (policy CapacityPolicy) Validate() error {
	if !policy.Enabled {
		return nil
	}
	for name, pair := range map[string][2]int64{
		"CPU":    {policy.CPUMillicores, policy.ReserveCPUMillicores},
		"memory": {policy.MemoryBytes, policy.ReserveMemoryBytes},
		"PIDs":   {policy.Pids, policy.ReservePids},
		"disk":   {policy.DiskBytes, policy.ReserveDiskBytes},
		"inodes": {policy.Inodes, policy.ReserveInodes},
	} {
		if pair[0] <= 0 || pair[1] < 0 || pair[1] >= pair[0] {
			return fmt.Errorf("%s capacity and reserve are invalid", name)
		}
	}
	return nil
}

func DataPath(root, instanceID string) (string, error) {
	if !safeIdentifier.MatchString(instanceID) || strings.Contains(instanceID, "..") {
		return "", errors.New("instance ID is unsafe for a data path")
	}
	cleanRoot := filepath.Clean(root)
	if !filepath.IsAbs(cleanRoot) || cleanRoot == string(filepath.Separator) {
		return "", errors.New("data root must be an absolute non-root path")
	}
	result := filepath.Join(cleanRoot, instanceID, "data")
	relative, err := filepath.Rel(cleanRoot, result)
	if err != nil || strings.HasPrefix(relative, "..") {
		return "", errors.New("data path escapes configured root")
	}
	return result, nil
}
