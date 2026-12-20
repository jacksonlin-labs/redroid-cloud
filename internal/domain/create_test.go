package domain

import (
	"path/filepath"
	"testing"
	"time"
)

func TestReservationInputValidationRejectsUnsafeAllocationPolicy(t *testing.T) {
	valid := ReservationInput{
		IdempotencyKey: "request-1",
		RequestHash:    "abcdef",
		InstanceID:     "ins-1",
		OperationID:    "op-1",
		LogicalSerial:  "rd-1",
		Spec: CreateSpec{
			ImageID:           "android-14",
			ResourceProfileID: "standard",
		},
		Policy: AllocationPolicy{
			ADBPortMin:   56000,
			ADBPortMax:   56099,
			ProjectIDMin: 20000,
			ProjectIDMax: 20099,
			DataRoot:     "/srv/redroid/instances",
			Network: InstanceNetworkPolicy{
				Name:    "redroid-net",
				Subnet:  "172.20.0.0/16",
				Gateway: "172.20.0.1",
				HostMin: 2,
				HostMax: 254,
			},
		},
		CreatedAt: time.Now(),
	}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid input rejected: %v", err)
	}

	invalid := valid
	invalid.Policy.DataRoot = "/"
	if err := invalid.Validate(); err == nil {
		t.Fatal("root data path accepted")
	}
	invalid = valid
	invalid.Policy.ADBPortMin = 555
	if err := invalid.Validate(); err == nil {
		t.Fatal("unsafe port pool accepted")
	}
	invalid = valid
	invalid.Policy.Network.Gateway = "10.0.0.1"
	if err := invalid.Validate(); err == nil {
		t.Fatal("gateway outside the instance subnet accepted")
	}
	invalid = valid
	invalid.Policy.Capacity = CapacityPolicy{
		Enabled:              true,
		CPUMillicores:        2000,
		MemoryBytes:          2 << 30,
		Pids:                 4096,
		DiskBytes:            10 << 30,
		Inodes:               1_000_000,
		ReserveCPUMillicores: 2000,
	}
	if err := invalid.Validate(); err == nil {
		t.Fatal("capacity with no usable CPU was accepted")
	}
}

func TestDataPathCannotEscapeConfiguredRoot(t *testing.T) {
	root := filepath.Join(t.TempDir(), "instances")
	path, err := DataPath(root, "ins-safe")
	if err != nil {
		t.Fatalf("DataPath() error = %v", err)
	}
	if path != filepath.Join(root, "ins-safe", "data") {
		t.Fatalf("path = %q", path)
	}
	for _, id := range []string{"../escape", "nested/escape", ".."} {
		if _, err := DataPath(root, id); err == nil {
			t.Fatalf("unsafe instance ID %q accepted", id)
		}
	}
}
