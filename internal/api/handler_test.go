package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/inventory"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/observation"
)

type fakeDatabase struct {
	err error
}

func (f fakeDatabase) PingContext(context.Context) error {
	return f.err
}

type fakeObservations struct {
	status observation.Status
}

func (f fakeObservations) Latest() observation.Status {
	return f.status
}

func availableStatus() observation.Status {
	at := time.Date(2026, time.July, 24, 12, 0, 0, 0, time.UTC)
	return observation.Status{
		Available:     true,
		LastSuccessAt: at,
		Report: observation.Report{
			RunID:        7,
			ReconciledAt: at,
			Inventory: inventory.Report{
				GeneratedAt: at,
				Counts:      inventory.Counts{Total: 5, LegacyRedroid: 5},
			},
		},
	}
}

func TestInventoryEndpointIsReadOnlyAndReturnsLatestPersistedSnapshot(t *testing.T) {
	handler := NewHandler(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: availableStatus()},
	)

	request := httptest.NewRequest(http.MethodGet, "/api/v1/inventory", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	for _, expected := range []string{`"runId":7`, `"legacyRedroid":5`, `"findings":[]`} {
		if !strings.Contains(response.Body.String(), expected) {
			t.Fatalf("body does not contain %s: %s", expected, response.Body.String())
		}
	}
	if response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q", response.Header().Get("Cache-Control"))
	}
}

func TestReadyFailsUntilAReconcileSucceeds(t *testing.T) {
	handler := NewHandler(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{},
	)

	request := httptest.NewRequest(http.MethodGet, "/health/ready", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d", response.Code)
	}
	if !strings.Contains(response.Body.String(), "RECONCILE_UNAVAILABLE") {
		t.Fatalf("body = %s", response.Body.String())
	}
}

func TestMetricsExposeInventoryAndReconcileState(t *testing.T) {
	status := availableStatus()
	status.ErrorCount = 2
	status.Report.Findings = []observation.Finding{{
		Kind:     "orphan-managed-container",
		Severity: "error",
	}}
	handler := NewHandler(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{status: status},
	)

	request := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d", response.Code)
	}
	for _, expected := range []string{
		`redroid_controller_reconcile_available 1`,
		`redroid_controller_reconcile_errors_total 2`,
		`classification="legacy-redroid"} 5`,
		`kind="orphan-managed-container",severity="error"} 1`,
	} {
		if !strings.Contains(response.Body.String(), expected) {
			t.Fatalf("metrics do not contain %q:\n%s", expected, response.Body.String())
		}
	}
}

func TestMutationRouteDoesNotExist(t *testing.T) {
	handler := NewHandler(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		fakeDatabase{},
		fakeObservations{},
	)

	request := httptest.NewRequest(http.MethodPost, "/api/v1/instances", strings.NewReader(`{}`))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d", response.Code)
	}
}
