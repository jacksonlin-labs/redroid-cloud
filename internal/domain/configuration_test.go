package domain

import (
	"errors"
	"testing"
)

func baseConfiguration() InstanceConfiguration {
	return InstanceConfiguration{
		Hardware: InstanceHardware{
			CPUMillicores:   2000,
			MemoryBytes:     3 << 30,
			MemorySwapBytes: 3 << 30,
			PidsLimit:       4096,
			DiskBytes:       10 << 30,
			InodeLimit:      1_000_000,
			Boot: BootProfile{
				Width:   1080,
				Height:  2400,
				DPI:     420,
				FPS:     60,
				GPUMode: "guest",
			},
		},
		ProxyProfileID: "",
		Publish:        true,
	}
}

func int64Pointer(value int64) *int64 { return &value }

func TestMergeClassifiesEachAdjustableFieldByHowItTakesEffect(t *testing.T) {
	current := baseConfiguration()
	proxy := "corp-http"
	publish := false
	for name, testCase := range map[string]struct {
		patch    InstanceConfigurationPatch
		expected ConfigurationChange
	}{
		"more memory needs the container rebuilt": {
			patch:    InstanceConfigurationPatch{MemoryBytes: int64Pointer(6 << 30)},
			expected: ConfigurationChange{Runtime: true},
		},
		"more cores need the container rebuilt": {
			patch:    InstanceConfigurationPatch{CPUMillicores: int64Pointer(4000)},
			expected: ConfigurationChange{Runtime: true},
		},
		"a proxy change needs the container rebuilt": {
			patch:    InstanceConfigurationPatch{ProxyProfileID: &proxy},
			expected: ConfigurationChange{Runtime: true},
		},
		"a display change needs the container rebuilt": {
			patch: InstanceConfigurationPatch{Boot: &BootProfile{
				Width: 1440, Height: 3200, DPI: 560, FPS: 60, GPUMode: "guest",
			}},
			expected: ConfigurationChange{Runtime: true},
		},
		"a bigger disk only needs the quota reapplied": {
			patch:    InstanceConfigurationPatch{DiskBytes: int64Pointer(20 << 30)},
			expected: ConfigurationChange{Quota: true},
		},
		"more inodes only need the quota reapplied": {
			patch:    InstanceConfigurationPatch{InodeLimit: int64Pointer(2_000_000)},
			expected: ConfigurationChange{Quota: true},
		},
		"publishing is a control plane change": {
			patch:    InstanceConfigurationPatch{Publish: &publish},
			expected: ConfigurationChange{Publication: true},
		},
	} {
		t.Run(name, func(t *testing.T) {
			_, change, err := testCase.patch.Merge(current, current.Hardware)
			if err != nil {
				t.Fatalf("Merge() error = %v", err)
			}
			if change != testCase.expected {
				t.Fatalf("change = %+v, want %+v", change, testCase.expected)
			}
		})
	}
}

func TestMergeRaisesSwapWithMemoryWhenSwapWasNotRequested(t *testing.T) {
	current := baseConfiguration()
	requested, _, err := InstanceConfigurationPatch{
		MemoryBytes: int64Pointer(6 << 30),
	}.Merge(current, current.Hardware)
	if err != nil {
		t.Fatalf("Merge() error = %v", err)
	}
	if requested.Hardware.MemorySwapBytes != 6<<30 {
		t.Fatalf("swap = %d, want %d", requested.Hardware.MemorySwapBytes, 6<<30)
	}
}

func TestMergeRejectsShrinkingPersistentQuotas(t *testing.T) {
	current := baseConfiguration()
	for name, patch := range map[string]InstanceConfigurationPatch{
		"disk":  {DiskBytes: int64Pointer(5 << 30)},
		"inode": {InodeLimit: int64Pointer(500_000)},
	} {
		t.Run(name, func(t *testing.T) {
			if _, _, err := patch.Merge(current, current.Hardware); !errors.Is(
				err,
				ErrQuotaShrinkRejected,
			) {
				t.Fatalf("Merge() error = %v, want ErrQuotaShrinkRejected", err)
			}
		})
	}
}

func TestMergeRejectsValuesOutsideTheRuntimeAllowlist(t *testing.T) {
	current := baseConfiguration()
	for name, patch := range map[string]InstanceConfigurationPatch{
		"fractional cores": {CPUMillicores: int64Pointer(1500)},
		"no cores":         {CPUMillicores: int64Pointer(0)},
		"tiny memory":      {MemoryBytes: int64Pointer(1 << 20)},
		"unknown gpu mode": {Boot: &BootProfile{
			Width: 1080, Height: 2400, DPI: 420, FPS: 60, GPUMode: "passthrough",
		}},
		"oversized screen": {Boot: &BootProfile{
			Width: 8192, Height: 2400, DPI: 420, FPS: 60, GPUMode: "guest",
		}},
	} {
		t.Run(name, func(t *testing.T) {
			if _, _, err := patch.Merge(current, current.Hardware); err == nil {
				t.Fatal("Merge() error = nil, want a validation error")
			}
		})
	}
}

func TestMergeRejectsARequestThatChangesNothing(t *testing.T) {
	current := baseConfiguration()
	if _, _, err := (InstanceConfigurationPatch{
		MemoryBytes: int64Pointer(current.Hardware.MemoryBytes),
	}).Merge(current, current.Hardware); !errors.Is(err, ErrConfigurationUnchanged) {
		t.Fatalf("Merge() error = %v, want ErrConfigurationUnchanged", err)
	}
}

func TestResetToProfileReturnsAnOverriddenInstanceToItsProfile(t *testing.T) {
	current := baseConfiguration()
	current.Hardware.CPUMillicores = 8000
	current.Hardware.MemoryBytes = 12 << 30
	current.Hardware.MemorySwapBytes = 12 << 30
	profile := baseConfiguration().Hardware
	// The profile has a smaller disk, and shrinking persistent quota stays
	// rejected even when the request is a reset.
	profile.DiskBytes = current.Hardware.DiskBytes
	requested, change, err := (InstanceConfigurationPatch{
		ResetToProfile: true,
	}).Merge(current, profile)
	if err != nil {
		t.Fatalf("Merge() error = %v", err)
	}
	if requested.Hardware != profile || !change.Runtime {
		t.Fatalf("requested = %+v change = %+v", requested.Hardware, change)
	}
}

func TestPlanReconfigureCoversRestartQuotaAndPublicationPaths(t *testing.T) {
	for name, testCase := range map[string]struct {
		plan  ReconfigurePlan
		steps []OperationStep
	}{
		"running instance with new hardware": {
			plan: ReconfigurePlan{
				RecreateContainer: true,
				Unpublish:         true,
				Publish:           true,
				Restart:           true,
			},
			steps: []OperationStep{
				StepMarkDraining,
				StepUnpublishDevice,
				StepStopContainer,
				StepRemoveContainer,
				StepCreateContainer,
				StepStartContainer,
				StepWaitAndroidReady,
				StepPublishDevice,
				StepMarkAvailable,
			},
		},
		"stopped instance stays stopped": {
			plan: ReconfigurePlan{RecreateContainer: true, ApplyQuota: true},
			steps: []OperationStep{
				StepMarkDraining,
				StepStopContainer,
				StepRemoveContainer,
				StepApplyQuota,
				StepCreateContainer,
				StepMarkStopped,
			},
		},
		"a bigger disk alone never touches the container": {
			plan:  ReconfigurePlan{ApplyQuota: true},
			steps: []OperationStep{StepApplyQuota},
		},
		"publishing alone only moves the publication": {
			plan: ReconfigurePlan{Publish: true, Restart: true},
			steps: []OperationStep{
				StepPublishDevice,
				StepMarkAvailable,
			},
		},
		"unpublishing alone only moves the publication": {
			plan: ReconfigurePlan{Unpublish: true, Restart: true},
			steps: []OperationStep{
				StepUnpublishDevice,
				StepMarkAvailable,
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			plan, err := PlanOperationWithOptions(
				OperationReconfigure,
				PlanOptions{Reconfigure: testCase.plan},
			)
			if err != nil {
				t.Fatalf("PlanOperationWithOptions() error = %v", err)
			}
			if len(plan.Steps) != len(testCase.steps) {
				t.Fatalf("steps = %v, want %v", plan.Steps, testCase.steps)
			}
			for index, step := range testCase.steps {
				if plan.Steps[index] != step {
					t.Fatalf("steps = %v, want %v", plan.Steps, testCase.steps)
				}
			}
		})
	}
}

func TestPlanReconfigureRejectsAnEmptyPlan(t *testing.T) {
	if _, err := PlanOperationWithOptions(
		OperationReconfigure,
		PlanOptions{},
	); err == nil {
		t.Fatal("PlanOperationWithOptions() error = nil, want a planning error")
	}
}
