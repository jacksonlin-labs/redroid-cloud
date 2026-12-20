package inventory

import (
	"context"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
)

type fakeRuntime struct {
	version    docker.Version
	containers []docker.ContainerSummary
}

func (f fakeRuntime) Version(context.Context) (docker.Version, error) {
	return f.version, nil
}

func (f fakeRuntime) ListContainers(context.Context, bool) ([]docker.ContainerSummary, error) {
	return f.containers, nil
}

func TestSnapshotClassifiesWithoutExposingArbitraryLabels(t *testing.T) {
	service := NewService(fakeRuntime{
		version: docker.Version{Version: "29.2.1", APIVersion: "1.53"},
		containers: []docker.ContainerSummary{
			{
				ID:    "legacy",
				Names: []string{"/redroid-14"},
				Image: "redroid/redroid@sha256:example",
				State: "running",
				Labels: map[string]string{
					"secret":                     "must-not-leak",
					"com.docker.compose.service": "redroid-14",
				},
			},
			{
				ID:    "managed",
				Names: []string{"/redroid-new"},
				Image: "redroid/redroid@sha256:example",
				State: "running",
				Labels: map[string]string{
					managedLabel:                            "true",
					"io.redroid-controller.instance-id":     "instance-1",
					"io.redroid-controller.internal-secret": "must-not-leak",
				},
			},
			{ID: "vector", Names: []string{"/vector"}, Image: "timberio/vector:0.41.1"},
		},
	})
	service.now = func() time.Time {
		return time.Date(2026, time.July, 24, 12, 0, 0, 0, time.UTC)
	}

	report, err := service.Snapshot(context.Background())
	if err != nil {
		t.Fatalf("Snapshot() error = %v", err)
	}

	if report.Counts.Managed != 1 || report.Counts.LegacyRedroid != 1 ||
		report.Counts.SupportService != 0 || report.Counts.Other != 1 {
		t.Fatalf("counts = %#v", report.Counts)
	}
	if report.Containers[0].Name != "redroid-14" {
		t.Fatalf("containers are not sorted: %#v", report.Containers)
	}
	for _, container := range report.Containers {
		if _, found := container.IdentityLabels["secret"]; found {
			t.Fatal("arbitrary label leaked")
		}
		if _, found := container.IdentityLabels["io.redroid-controller.internal-secret"]; found {
			t.Fatal("internal label leaked")
		}
	}
}
