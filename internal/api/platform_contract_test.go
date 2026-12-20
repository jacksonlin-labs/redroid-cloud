package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

type platformContractRepository struct {
	*fakeMutationRepository
}

func (repository *platformContractRepository) ListInstances(
	context.Context,
) ([]domain.InstanceView, error) {
	return []domain.InstanceView{{
		ID:                "ins-contract",
		DisplayName:       "Contract Android 14",
		LogicalSerial:     "rd-contract",
		DesiredState:      domain.DesiredRunning,
		ObservedState:     domain.StateAvailable,
		HealthState:       domain.HealthHealthy,
		PublicationState:  domain.PublicationPublished,
		Publish:           true,
		ImageID:           "android-14",
		AndroidRelease:    "14",
		APILevel:          34,
		ResourceProfileID: "standard",
		CPUMillicores:     2000,
		MemoryBytes:       4294967296,
		MemorySwapBytes:   4294967296,
		PidsLimit:         4096,
		DiskBytes:         10737418240,
		InodeLimit:        100000,
		BootProfile: domain.BootProfile{
			Width:   1080,
			Height:  2400,
			DPI:     420,
			FPS:     60,
			GPUMode: "guest",
		},
		ADBPort:        56000,
		DataPath:       "/srv/redroid/instances/ins-contract/data",
		ProjectID:      20000,
		LeaseStatus:    domain.LeaseActive,
		LeaseExpiresAt: time.Date(2026, time.August, 10, 2, 0, 0, 0, time.UTC),
		LeaseMaxAt:     time.Date(2026, time.August, 11, 0, 0, 0, 0, time.UTC),
		UpdatedAt:      time.Date(2026, time.August, 10, 0, 0, 0, 0, time.UTC),
	}}, nil
}

func assertJSONFixture(t *testing.T, fixture string, actual []byte) {
	t.Helper()
	expected, err := os.ReadFile(filepath.Join(
		"..", "..", "packages", "controller-client", "fixtures", "go-handler", fixture,
	))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var expectedJSON, actualJSON any
	if err := json.Unmarshal(expected, &expectedJSON); err != nil {
		t.Fatalf("decode expected fixture: %v", err)
	}
	if err := json.Unmarshal(actual, &actualJSON); err != nil {
		t.Fatalf("decode handler response: %v", err)
	}
	if !equalJSON(expectedJSON, actualJSON) {
		t.Fatalf("handler response does not match %s\nactual=%s", fixture, actual)
	}
}

func equalJSON(left, right any) bool {
	leftJSON, _ := json.Marshal(left)
	rightJSON, _ := json.Marshal(right)
	return string(leftJSON) == string(rightJSON)
}

func TestPlatformClientFixturesComeFromRealGoHandler(t *testing.T) {
	repository := &platformContractRepository{fakeMutationRepository: &fakeMutationRepository{}}
	handler := mutationHandler(t, &fakeProvisionService{}, &fakeLifecycleScheduler{}, repository)

	unauthorized := httptestRequest(t, handler, "GET", "/api/v1/instances", false)
	assertJSONFixture(t, "unauthorized.json", unauthorized)
	authorized := httptestRequest(t, handler, "GET", "/api/v1/instances", true)
	assertJSONFixture(t, "instances.json", authorized)
}

func httptestRequest(t *testing.T, handler http.Handler, method, path string, authorized bool) []byte {
	t.Helper()
	request := httptest.NewRequest(method, path, nil)
	if authorized {
		request.Header.Set("Authorization", "Bearer "+testMutationToken)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response.Body.Bytes()
}
