package observation

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/inventory"
)

type fakeSource struct {
	report inventory.Report
	err    error
}

func (f fakeSource) Snapshot(context.Context) (inventory.Report, error) {
	return f.report, f.err
}

type fakeRepository struct {
	instanceIDs []string
	runID       int64
	saved       Report
	err         error
}

func (f *fakeRepository) ListActiveInstanceIDs(context.Context) ([]string, error) {
	return f.instanceIDs, f.err
}

func (f *fakeRepository) SaveObservation(
	_ context.Context,
	report Report,
	_ int,
) (int64, error) {
	f.saved = report
	return f.runID, f.err
}

func TestObserveDetectsOrphanMissingDuplicateAndUnidentifiedManagedContainers(t *testing.T) {
	source := fakeSource{report: inventory.Report{
		GeneratedAt: time.Date(2026, time.July, 24, 12, 0, 0, 0, time.UTC),
		Containers: []inventory.ContainerView{
			{
				ID:             "first",
				Classification: "managed",
				IdentityLabels: map[string]string{instanceIDLabel: "instance-1"},
			},
			{
				ID:             "duplicate",
				Classification: "managed",
				IdentityLabels: map[string]string{instanceIDLabel: "instance-1"},
			},
			{
				ID:             "orphan",
				Classification: "managed",
				IdentityLabels: map[string]string{instanceIDLabel: "instance-orphan"},
			},
			{ID: "unidentified", Classification: "managed"},
			{ID: "legacy", Classification: "legacy-redroid"},
		},
	}}
	repository := &fakeRepository{
		instanceIDs: []string{"instance-1", "instance-missing"},
		runID:       42,
	}
	service := NewService(source, repository, 100)
	service.now = func() time.Time {
		return time.Date(2026, time.July, 24, 12, 1, 0, 0, time.UTC)
	}

	report, err := service.Observe(context.Background())
	if err != nil {
		t.Fatalf("Observe() error = %v", err)
	}
	if report.RunID != 42 {
		t.Fatalf("RunID = %d", report.RunID)
	}
	kinds := make(map[string]int)
	for _, finding := range report.Findings {
		kinds[finding.Kind]++
	}
	expected := map[string]int{
		"duplicate-managed-container":           1,
		"managed-container-missing-instance-id": 1,
		"missing-managed-container":             1,
		"orphan-managed-container":              1,
	}
	for kind, count := range expected {
		if kinds[kind] != count {
			t.Fatalf("finding %s count = %d, all = %#v", kind, kinds[kind], kinds)
		}
	}
	if !service.Latest().Available {
		t.Fatal("latest observation is not available")
	}
}

func TestObserveFailurePreservesLastSuccessAndIncrementsErrorCount(t *testing.T) {
	repository := &fakeRepository{runID: 1}
	source := &mutableSource{}
	service := NewService(source, repository, 100)

	if _, err := service.Observe(context.Background()); err != nil {
		t.Fatalf("first Observe() error = %v", err)
	}
	source.err = errors.New("Docker unavailable")
	if _, err := service.Observe(context.Background()); err == nil {
		t.Fatal("second Observe() unexpectedly succeeded")
	}
	status := service.Latest()
	if !status.Available {
		t.Fatal("last successful observation was discarded")
	}
	if status.ErrorCount != 1 || status.LastError == "" {
		t.Fatalf("status = %#v", status)
	}
}

type mutableSource struct {
	err error
}

func (s *mutableSource) Snapshot(context.Context) (inventory.Report, error) {
	return inventory.Report{}, s.err
}
