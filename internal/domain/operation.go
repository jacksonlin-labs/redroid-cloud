package domain

import (
	"errors"
	"fmt"
	"time"
)

type OperationType string

const (
	OperationCreate  OperationType = "create"
	OperationStart   OperationType = "start"
	OperationStop    OperationType = "stop"
	OperationReset   OperationType = "reset"
	OperationRebuild OperationType = "rebuild"
	OperationDelete  OperationType = "delete"
	OperationReclaim OperationType = "reclaim"
	// OperationReconfigure applies a configuration change that the running
	// container cannot pick up on its own.
	OperationReconfigure OperationType = "reconfigure"
)

type OperationStatus string

const (
	OperationQueued    OperationStatus = "queued"
	OperationRunning   OperationStatus = "running"
	OperationRetry     OperationStatus = "retry"
	OperationSucceeded OperationStatus = "succeeded"
	OperationFailed    OperationStatus = "failed"
	OperationCanceled  OperationStatus = "canceled"
)

var (
	ErrNoOperation            = errors.New("no eligible operation")
	ErrLeaseLost              = errors.New("operation lease is not owned by this worker")
	ErrStepMismatch           = errors.New("operation step does not match checkpoint")
	ErrOperationNotCancelable = errors.New("operation is not cancelable")
)

type ClaimedOperation struct {
	ID              string
	InstanceID      string
	Type            OperationType
	Step            OperationStep
	StepIndex       int
	Attempt         int
	MaxAttempts     int
	CancelRequested bool
	LeaseUntil      time.Time
}

type StepFailure struct {
	Code      string
	Detail    string
	Retryable bool
}

type OperationStep string

const (
	StepPrepareData       OperationStep = "prepare_data"
	StepApplyQuota        OperationStep = "apply_quota"
	StepCreateContainer   OperationStep = "create_container"
	StepStartContainer    OperationStep = "start_container"
	StepWaitAndroidReady  OperationStep = "wait_android_ready"
	StepPublishDevice     OperationStep = "publish_device"
	StepUnpublishDevice   OperationStep = "unpublish_device"
	StepMarkAvailable     OperationStep = "mark_available"
	StepMarkDraining      OperationStep = "mark_draining"
	StepStopContainer     OperationStep = "stop_container"
	StepMarkStopped       OperationStep = "mark_stopped"
	StepRemoveContainer   OperationStep = "remove_container"
	StepQuarantineData    OperationStep = "quarantine_data"
	StepRotateProjectID   OperationStep = "rotate_project_id"
	StepReleaseQuota      OperationStep = "release_quota"
	StepReleaseAllocation OperationStep = "release_allocation"
	StepMarkDeleted       OperationStep = "mark_deleted"
)

type OperationPlan struct {
	Type  OperationType
	Steps []OperationStep
}

// ReconfigurePlan describes how a persisted configuration change has to reach
// one instance. The scheduler fills it in from the change classification and
// the instance state at scheduling time, and it is stored with the operation so
// a resumed worker replans identically.
type ReconfigurePlan struct {
	// RecreateContainer removes and creates the container so container-time
	// settings (CPU, memory, PID limit, boot profile, proxy) take effect.
	RecreateContainer bool `json:"recreateContainer,omitempty"`
	// ApplyQuota reapplies the XFS project quota for a disk or inode change.
	ApplyQuota bool `json:"applyQuota,omitempty"`
	// Unpublish takes the device off the provider adb server because it is
	// published today.
	Unpublish bool `json:"unpublish,omitempty"`
	// Publish leaves the device published when the plan finishes.
	Publish bool `json:"publish,omitempty"`
	// Restart starts the container again; false leaves the instance stopped.
	Restart bool `json:"restart,omitempty"`
}

func (plan ReconfigurePlan) Empty() bool {
	return !plan.RecreateContainer && !plan.ApplyQuota &&
		!plan.Unpublish && !plan.Publish
}

// PlanOptions carries everything that shapes an operation plan beyond its type.
type PlanOptions struct {
	ResetData   bool
	Publish     bool
	Reconfigure ReconfigurePlan
}

func PlanOperation(operationType OperationType, resetData bool) (OperationPlan, error) {
	return PlanOperationWithPublication(operationType, resetData, false)
}

func PlanOperationWithPublication(
	operationType OperationType,
	resetData bool,
	publish bool,
) (OperationPlan, error) {
	return PlanOperationWithOptions(operationType, PlanOptions{
		ResetData: resetData,
		Publish:   publish,
	})
}

func PlanOperationWithOptions(
	operationType OperationType,
	options PlanOptions,
) (OperationPlan, error) {
	resetData := options.ResetData
	publish := options.Publish
	var steps []OperationStep
	switch operationType {
	case OperationCreate:
		steps = []OperationStep{
			StepPrepareData,
			StepApplyQuota,
			StepCreateContainer,
			StepStartContainer,
			StepWaitAndroidReady,
		}
		if publish {
			steps = append(steps, StepPublishDevice)
		}
		steps = append(steps, StepMarkAvailable)
	case OperationStart:
		steps = []OperationStep{
			StepStartContainer,
			StepWaitAndroidReady,
		}
		if publish {
			steps = append(steps, StepPublishDevice)
		}
		steps = append(steps, StepMarkAvailable)
	case OperationStop:
		steps = []OperationStep{StepMarkDraining}
		if publish {
			steps = append(steps, StepUnpublishDevice)
		}
		steps = append(steps,
			StepStopContainer,
			StepMarkStopped,
		)
	case OperationReset:
		steps = []OperationStep{StepMarkDraining}
		if publish {
			steps = append(steps, StepUnpublishDevice)
		}
		steps = append(steps,
			StepStopContainer,
			StepRemoveContainer,
			StepQuarantineData,
			StepRotateProjectID,
			StepPrepareData,
			StepApplyQuota,
			StepCreateContainer,
			StepStartContainer,
			StepWaitAndroidReady,
		)
		if publish {
			steps = append(steps, StepPublishDevice)
		}
		steps = append(steps, StepMarkAvailable)
	case OperationRebuild:
		steps = []OperationStep{StepMarkDraining}
		if publish {
			steps = append(steps, StepUnpublishDevice)
		}
		steps = append(steps,
			StepStopContainer,
			StepRemoveContainer,
		)
		if resetData {
			steps = append(
				steps,
				StepQuarantineData,
				StepRotateProjectID,
				StepPrepareData,
				StepApplyQuota,
			)
		}
		steps = append(
			steps,
			StepCreateContainer,
			StepStartContainer,
			StepWaitAndroidReady,
		)
		if publish {
			steps = append(steps, StepPublishDevice)
		}
		steps = append(steps, StepMarkAvailable)
	case OperationReconfigure:
		return planReconfigure(options.Reconfigure)
	case OperationDelete:
		steps = []OperationStep{StepMarkDraining}
		if publish {
			steps = append(steps, StepUnpublishDevice)
		}
		steps = append(steps,
			StepStopContainer,
			StepRemoveContainer,
			StepQuarantineData,
			StepReleaseAllocation,
			StepMarkDeleted,
		)
	case OperationReclaim:
		steps = []OperationStep{StepMarkDraining}
		if publish {
			steps = append(steps, StepUnpublishDevice)
		}
		steps = append(steps,
			StepStopContainer,
			StepRemoveContainer,
			StepQuarantineData,
			StepRotateProjectID,
			StepPrepareData,
			StepApplyQuota,
			StepCreateContainer,
			StepMarkStopped,
		)
	default:
		return OperationPlan{}, fmt.Errorf("unsupported operation type %q", operationType)
	}
	return OperationPlan{Type: operationType, Steps: steps}, nil
}

func planReconfigure(plan ReconfigurePlan) (OperationPlan, error) {
	if plan.Empty() {
		return OperationPlan{}, errors.New(
			"reconfigure plan has no step to run",
		)
	}
	if plan.Publish && !plan.Restart && plan.RecreateContainer {
		return OperationPlan{}, errors.New(
			"a stopped instance cannot finish a reconfigure published",
		)
	}
	var steps []OperationStep
	if !plan.RecreateContainer {
		if plan.ApplyQuota {
			steps = append(steps, StepApplyQuota)
		}
		if plan.Unpublish {
			steps = append(steps, StepUnpublishDevice)
		}
		if plan.Publish {
			steps = append(steps, StepPublishDevice)
		}
		if plan.Unpublish || plan.Publish {
			steps = append(steps, StepMarkAvailable)
		}
		return OperationPlan{Type: OperationReconfigure, Steps: steps}, nil
	}
	steps = []OperationStep{StepMarkDraining}
	if plan.Unpublish {
		steps = append(steps, StepUnpublishDevice)
	}
	steps = append(steps, StepStopContainer, StepRemoveContainer)
	if plan.ApplyQuota {
		steps = append(steps, StepApplyQuota)
	}
	steps = append(steps, StepCreateContainer)
	if !plan.Restart {
		return OperationPlan{
			Type:  OperationReconfigure,
			Steps: append(steps, StepMarkStopped),
		}, nil
	}
	steps = append(steps, StepStartContainer, StepWaitAndroidReady)
	if plan.Publish {
		steps = append(steps, StepPublishDevice)
	}
	return OperationPlan{
		Type:  OperationReconfigure,
		Steps: append(steps, StepMarkAvailable),
	}, nil
}
