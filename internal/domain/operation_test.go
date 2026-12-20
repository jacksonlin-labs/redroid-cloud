package domain

import (
	"slices"
	"testing"
)

func TestDeletePlanTransfersProjectOwnershipBeforeReleasingAllocation(t *testing.T) {
	plan, err := PlanOperation(OperationDelete, true)
	if err != nil {
		t.Fatalf("PlanOperation() error = %v", err)
	}
	remove := slices.Index(plan.Steps, StepRemoveContainer)
	quarantine := slices.Index(plan.Steps, StepQuarantineData)
	releaseAllocation := slices.Index(plan.Steps, StepReleaseAllocation)
	deleted := slices.Index(plan.Steps, StepMarkDeleted)
	if !(remove < quarantine &&
		quarantine < releaseAllocation &&
		releaseAllocation < deleted) {
		t.Fatalf("unsafe delete plan = %#v", plan.Steps)
	}
	if slices.Contains(plan.Steps, StepReleaseQuota) {
		t.Fatalf("delete plan releases quota before quarantine cleanup: %#v", plan.Steps)
	}
}

func TestRebuildPreservesDataUnlessResetWasExplicit(t *testing.T) {
	preserve, err := PlanOperation(OperationRebuild, false)
	if err != nil {
		t.Fatalf("preserve PlanOperation() error = %v", err)
	}
	reset, err := PlanOperation(OperationRebuild, true)
	if err != nil {
		t.Fatalf("reset PlanOperation() error = %v", err)
	}
	if slices.Contains(preserve.Steps, StepQuarantineData) {
		t.Fatalf("preserve plan quarantines data: %#v", preserve.Steps)
	}
	if !slices.Contains(reset.Steps, StepQuarantineData) {
		t.Fatalf("reset plan does not quarantine data: %#v", reset.Steps)
	}
	quarantine := slices.Index(reset.Steps, StepQuarantineData)
	rotate := slices.Index(reset.Steps, StepRotateProjectID)
	prepare := slices.Index(reset.Steps, StepPrepareData)
	if !(quarantine < rotate && rotate < prepare) {
		t.Fatalf("reset plan does not rotate project ID safely: %#v", reset.Steps)
	}
}

func TestUnknownOperationHasNoPlan(t *testing.T) {
	if _, err := PlanOperation("arbitrary", false); err == nil {
		t.Fatal("unknown operation accepted")
	}
}

func TestPublicationPlanPublishesAfterReadyAndUnpublishesBeforeStop(t *testing.T) {
	create, err := PlanOperationWithPublication(OperationCreate, false, true)
	if err != nil {
		t.Fatalf("create PlanOperationWithPublication() error = %v", err)
	}
	ready := slices.Index(create.Steps, StepWaitAndroidReady)
	publish := slices.Index(create.Steps, StepPublishDevice)
	available := slices.Index(create.Steps, StepMarkAvailable)
	if !(ready < publish && publish < available) {
		t.Fatalf("unsafe create publication plan = %#v", create.Steps)
	}
	stop, err := PlanOperationWithPublication(OperationStop, false, true)
	if err != nil {
		t.Fatalf("stop PlanOperationWithPublication() error = %v", err)
	}
	unpublish := slices.Index(stop.Steps, StepUnpublishDevice)
	stopContainer := slices.Index(stop.Steps, StepStopContainer)
	if unpublish < 0 || unpublish > stopContainer {
		t.Fatalf("unsafe stop publication plan = %#v", stop.Steps)
	}
}

func TestReclaimPlanResetsDataAndLeavesContainerStopped(t *testing.T) {
	plan, err := PlanOperationWithPublication(OperationReclaim, true, true)
	if err != nil {
		t.Fatalf("PlanOperationWithPublication() error = %v", err)
	}
	for _, step := range []OperationStep{
		StepUnpublishDevice,
		StepQuarantineData,
		StepRotateProjectID,
		StepPrepareData,
		StepApplyQuota,
		StepCreateContainer,
		StepMarkStopped,
	} {
		if !slices.Contains(plan.Steps, step) {
			t.Fatalf("reclaim plan missing %s: %#v", step, plan.Steps)
		}
	}
	if slices.Contains(plan.Steps, StepStartContainer) ||
		slices.Contains(plan.Steps, StepMarkAvailable) {
		t.Fatalf("reclaim plan starts stopped instance: %#v", plan.Steps)
	}
}
