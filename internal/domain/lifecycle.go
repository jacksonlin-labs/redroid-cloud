package domain

import (
	"encoding/json"
	"errors"
	"time"
)

type OperationInput struct {
	ID             string
	InstanceID     string
	IdempotencyKey string
	RequestHash    string
	Type           OperationType
	ResetData      bool
	Capacity       CapacityPolicy
	CreatedAt      time.Time
}

func (input OperationInput) Validate() error {
	if !safeIdentifier.MatchString(input.ID) ||
		!safeIdentifier.MatchString(input.InstanceID) ||
		!safeIdentifier.MatchString(input.IdempotencyKey) ||
		!safeIdentifier.MatchString(input.RequestHash) ||
		input.CreatedAt.IsZero() {
		return errors.New("operation input identity is invalid")
	}
	switch input.Type {
	case OperationStart,
		OperationStop,
		OperationReset,
		OperationRebuild,
		OperationDelete:
	default:
		return errors.New("operation type is not user schedulable")
	}
	if input.Type != OperationRebuild && input.ResetData {
		return errors.New("resetData is only valid for rebuild")
	}
	if err := input.Capacity.Validate(); err != nil {
		return err
	}
	return nil
}

type OperationTicket struct {
	OperationID string          `json:"operationId"`
	InstanceID  string          `json:"instanceId"`
	Type        OperationType   `json:"type"`
	Status      OperationStatus `json:"status"`
	Reused      bool            `json:"reused"`
}

type InstanceView struct {
	ID                string           `json:"id"`
	DisplayName       string           `json:"displayName"`
	LogicalSerial     string           `json:"logicalSerial"`
	DesiredState      DesiredState     `json:"desiredState"`
	ObservedState     InstanceState    `json:"observedState"`
	HealthState       HealthState      `json:"healthState"`
	PublicationState  PublicationState `json:"publicationState"`
	Publish           bool             `json:"publish"`
	ImageID           string           `json:"imageId"`
	AndroidRelease    string           `json:"androidRelease"`
	APILevel          int              `json:"apiLevel"`
	ResourceProfileID string           `json:"resourceProfileId"`
	ProxyProfileID    string           `json:"proxyProfileId,omitempty"`
	DeviceProfileID   string           `json:"deviceProfileId,omitempty"`
	// DeviceIdentity is absent when the instance carries no device profile,
	// which is the default and what every instance had before profiles existed.
	DeviceIdentity  *DeviceIdentityView `json:"deviceIdentity,omitempty"`
	CPUMillicores   int64               `json:"cpuMillicores"`
	MemoryBytes     int64               `json:"memoryBytes"`
	MemorySwapBytes int64               `json:"memorySwapBytes"`
	PidsLimit       int64               `json:"pidsLimit"`
	DiskBytes       int64               `json:"diskBytes"`
	InodeLimit      int64               `json:"inodeLimit"`
	BootProfile     BootProfile         `json:"bootProfile"`
	// HardwareCustomized reports that at least one hardware field was adjusted
	// for this instance and no longer follows its resource profile.
	HardwareCustomized bool        `json:"hardwareCustomized"`
	ConfiguredAt       *time.Time  `json:"configuredAt,omitempty"`
	ADBPort            int         `json:"adbPort"`
	DataPath           string      `json:"dataPath"`
	ProjectID          int         `json:"projectId"`
	LeaseStatus        LeaseStatus `json:"leaseStatus,omitempty"`
	LeaseExpiresAt     time.Time   `json:"leaseExpiresAt,omitempty"`
	LeaseMaxAt         time.Time   `json:"leaseMaxAt,omitempty"`
	UpdatedAt          time.Time   `json:"updatedAt"`
}

// DeviceIdentityView is the derived half of an instance's device identity. The
// seed it comes from is deliberately absent: it is the one value here that is
// not reproducible from the others, and nothing outside the Controller needs it.
type DeviceIdentityView struct {
	Serial        string `json:"serial"`
	WiFiMAC       string `json:"wifiMac"`
	BluetoothMAC  string `json:"bluetoothMac"`
	AndroidID     string `json:"androidId"`
	AdvertisingID string `json:"advertisingId"`
}

type OperationView struct {
	ID              string          `json:"id"`
	InstanceID      string          `json:"instanceId"`
	Type            OperationType   `json:"type"`
	Status          OperationStatus `json:"status"`
	CurrentStep     string          `json:"currentStep"`
	StepIndex       int             `json:"stepIndex"`
	Attempt         int             `json:"attempt"`
	MaxAttempts     int             `json:"maxAttempts"`
	LastErrorCode   string          `json:"lastErrorCode,omitempty"`
	LastErrorDetail string          `json:"lastErrorDetail,omitempty"`
	CreatedAt       time.Time       `json:"createdAt"`
	UpdatedAt       time.Time       `json:"updatedAt"`
}

type OperationFilter struct {
	InstanceID string
	Status     OperationStatus
	Type       OperationType
	Limit      int
	Offset     int
}

type OperationPage struct {
	Operations []OperationView `json:"operations"`
	Total      int             `json:"total"`
	Limit      int             `json:"limit"`
	Offset     int             `json:"offset"`
}

type ControlPlaneMetrics struct {
	InstancesByState   map[InstanceState]int
	OperationsByStatus map[OperationStatus]int
	LeasesByStatus     map[LeaseStatus]int
	QuarantinesByState map[QuarantineStatus]int
	ActiveADBPorts     int
	ActiveProjectIDs   int
}

type CapacityUsage struct {
	CPUMillicores int64
	MemoryBytes   int64
	Pids          int64
	DiskBytes     int64
	Inodes        int64
}

type QuarantineView struct {
	ID                 string           `json:"id"`
	OperationID        string           `json:"operationId"`
	InstanceID         string           `json:"instanceId"`
	QuarantinePath     string           `json:"quarantinePath"`
	ProjectID          int              `json:"projectId"`
	Status             QuarantineStatus `json:"status"`
	RetentionUntil     time.Time        `json:"retentionUntil"`
	CleanupAttempt     int              `json:"cleanupAttempt"`
	CleanupMaxAttempts int              `json:"cleanupMaxAttempts"`
	LastError          string           `json:"lastError,omitempty"`
}

type AuditEventView struct {
	ID         int64           `json:"id"`
	Actor      string          `json:"actor"`
	Source     string          `json:"source"`
	Action     string          `json:"action"`
	TargetType string          `json:"targetType"`
	TargetID   string          `json:"targetId"`
	Result     string          `json:"result"`
	Event      json.RawMessage `json:"event"`
	CreatedAt  time.Time       `json:"createdAt"`
}
