package api

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/inventory"
	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/observation"
)

type databasePinger interface {
	PingContext(context.Context) error
}

type observationReader interface {
	Latest() observation.Status
}

type controlMetricsReader interface {
	ControlPlaneMetrics(context.Context) (domain.ControlPlaneMetrics, error)
}

type Handler struct {
	logger          *slog.Logger
	database        databasePinger
	observations    observationReader
	mux             *http.ServeMux
	observationOnly bool
	controlMetrics  controlMetricsReader
	// attachReconnects reports the attach reconciler's counter; nil when the
	// reconciler does not run.
	attachReconnects func() uint64
}

func NewHandler(
	logger *slog.Logger,
	database databasePinger,
	observations observationReader,
) http.Handler {
	handler := &Handler{
		logger:          logger,
		database:        database,
		observations:    observations,
		mux:             http.NewServeMux(),
		observationOnly: true,
	}
	handler.routes()
	return handler
}

func newBaseHandler(
	logger *slog.Logger,
	database databasePinger,
	observations observationReader,
) *Handler {
	return &Handler{
		logger:       logger,
		database:     database,
		observations: observations,
		mux:          http.NewServeMux(),
	}
}

func (h *Handler) routes() {
	h.mux.HandleFunc("GET /health/live", h.live)
	h.mux.HandleFunc("GET /health/ready", h.ready)
	h.mux.HandleFunc("GET /api/v1/inventory", h.inventorySnapshot)
	h.mux.HandleFunc("GET /metrics", h.metrics)
}

func (h *Handler) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	writer.Header().Set("Cache-Control", "no-store")
	h.mux.ServeHTTP(writer, request)
}

func (h *Handler) live(writer http.ResponseWriter, _ *http.Request) {
	writeJSON(writer, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handler) ready(writer http.ResponseWriter, request *http.Request) {
	if err := h.database.PingContext(request.Context()); err != nil {
		h.logger.Error("database readiness failed", "error", err)
		writeError(writer, http.StatusServiceUnavailable, "DATABASE_UNAVAILABLE")
		return
	}
	if status := h.observations.Latest(); !status.Available || status.LastError != "" {
		if status.LastError == "" {
			h.logger.Info("reconcile has not completed yet")
		} else {
			h.logger.Error("reconcile readiness failed", "error", status.LastError)
		}
		writeError(writer, http.StatusServiceUnavailable, "RECONCILE_UNAVAILABLE")
		return
	}
	writeJSON(writer, http.StatusOK, map[string]any{
		"status":          "ready",
		"observationOnly": h.observationOnly,
	})
}

func (h *Handler) inventorySnapshot(writer http.ResponseWriter, _ *http.Request) {
	status := h.observations.Latest()
	if !status.Available {
		writeError(writer, http.StatusServiceUnavailable, "RECONCILE_UNAVAILABLE")
		return
	}
	report := status.Report
	writeJSON(writer, http.StatusOK, inventoryResponse{
		RunID:         report.RunID,
		GeneratedAt:   report.Inventory.GeneratedAt,
		ReconciledAt:  report.ReconciledAt,
		DockerVersion: report.Inventory.DockerVersion,
		DockerAPI:     report.Inventory.DockerAPI,
		Counts:        report.Inventory.Counts,
		Containers:    report.Inventory.Containers,
		Findings:      append([]observation.Finding{}, report.Findings...),
	})
}

type inventoryResponse struct {
	RunID         int64                     `json:"runId"`
	GeneratedAt   time.Time                 `json:"generatedAt"`
	ReconciledAt  time.Time                 `json:"reconciledAt"`
	DockerVersion string                    `json:"dockerVersion"`
	DockerAPI     string                    `json:"dockerApi"`
	Counts        inventory.Counts          `json:"counts"`
	Containers    []inventory.ContainerView `json:"containers"`
	Findings      []observation.Finding     `json:"findings"`
}

func (h *Handler) metrics(writer http.ResponseWriter, request *http.Request) {
	status := h.observations.Latest()
	writer.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	writer.WriteHeader(http.StatusOK)

	available := 0
	if status.Available && status.LastError == "" {
		available = 1
	}
	var output strings.Builder
	fmt.Fprintln(&output, "# HELP redroid_controller_reconcile_available Whether a successful observation is available.")
	fmt.Fprintln(&output, "# TYPE redroid_controller_reconcile_available gauge")
	fmt.Fprintf(&output, "redroid_controller_reconcile_available %d\n", available)
	fmt.Fprintln(&output, "# HELP redroid_controller_reconcile_errors_total Total failed observation attempts.")
	fmt.Fprintln(&output, "# TYPE redroid_controller_reconcile_errors_total counter")
	fmt.Fprintf(&output, "redroid_controller_reconcile_errors_total %d\n", status.ErrorCount)
	if !status.LastSuccessAt.IsZero() {
		fmt.Fprintln(&output, "# HELP redroid_controller_reconcile_last_success_timestamp_seconds Last successful observation Unix timestamp.")
		fmt.Fprintln(&output, "# TYPE redroid_controller_reconcile_last_success_timestamp_seconds gauge")
		fmt.Fprintf(
			&output,
			"redroid_controller_reconcile_last_success_timestamp_seconds %d\n",
			status.LastSuccessAt.Unix(),
		)
	}
	if status.Available {
		fmt.Fprintln(&output, "# HELP redroid_controller_inventory_containers Current containers by classification.")
		fmt.Fprintln(&output, "# TYPE redroid_controller_inventory_containers gauge")
		counts := status.Report.Inventory.Counts
		for _, entry := range []struct {
			name  string
			value int
		}{
			{"managed", counts.Managed},
			{"legacy-redroid", counts.LegacyRedroid},
			{"support-service", counts.SupportService},
			{"other", counts.Other},
		} {
			fmt.Fprintf(
				&output,
				"redroid_controller_inventory_containers{classification=%s} %d\n",
				strconv.Quote(entry.name),
				entry.value,
			)
		}
		fmt.Fprintln(&output, "# HELP redroid_controller_reconcile_findings Current findings by kind and severity.")
		fmt.Fprintln(&output, "# TYPE redroid_controller_reconcile_findings gauge")
		findingCounts := make(map[string]int)
		for _, finding := range status.Report.Findings {
			key := finding.Kind + "\x00" + finding.Severity
			findingCounts[key]++
		}
		keys := make([]string, 0, len(findingCounts))
		for key := range findingCounts {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			parts := strings.SplitN(key, "\x00", 2)
			fmt.Fprintf(
				&output,
				"redroid_controller_reconcile_findings{kind=%s,severity=%s} %d\n",
				strconv.Quote(parts[0]),
				strconv.Quote(parts[1]),
				findingCounts[key],
			)
		}
	}
	if h.controlMetrics != nil {
		metrics, err := h.controlMetrics.ControlPlaneMetrics(request.Context())
		if err != nil {
			h.logger.Error("control-plane metrics query failed", "error", err)
			fmt.Fprintln(&output, "# HELP redroid_controller_control_metrics_available Whether control-plane metrics could be queried.")
			fmt.Fprintln(&output, "# TYPE redroid_controller_control_metrics_available gauge")
			fmt.Fprintln(&output, "redroid_controller_control_metrics_available 0")
		} else {
			writeControlPlaneMetrics(&output, metrics)
		}
	}
	if h.attachReconnects != nil {
		fmt.Fprintln(&output, "# HELP redroid_controller_adb_attach_reconnects_total Published instances reconnected to the provider adb server.")
		fmt.Fprintln(&output, "# TYPE redroid_controller_adb_attach_reconnects_total counter")
		fmt.Fprintf(&output, "redroid_controller_adb_attach_reconnects_total %d\n", h.attachReconnects())
	}
	_, _ = writer.Write([]byte(output.String()))
}

func writeControlPlaneMetrics(
	output *strings.Builder,
	metrics domain.ControlPlaneMetrics,
) {
	fmt.Fprintln(output, "# HELP redroid_controller_control_metrics_available Whether control-plane metrics could be queried.")
	fmt.Fprintln(output, "# TYPE redroid_controller_control_metrics_available gauge")
	fmt.Fprintln(output, "redroid_controller_control_metrics_available 1")
	writeEnumMetric(output, "instances", "state", enumCounts(metrics.InstancesByState))
	writeEnumMetric(output, "operations", "status", enumCounts(metrics.OperationsByStatus))
	writeEnumMetric(output, "leases", "status", enumCounts(metrics.LeasesByStatus))
	writeEnumMetric(output, "quarantines", "status", enumCounts(metrics.QuarantinesByState))
	fmt.Fprintln(output, "# HELP redroid_controller_active_allocations Current active allocation reservations.")
	fmt.Fprintln(output, "# TYPE redroid_controller_active_allocations gauge")
	fmt.Fprintf(output, "redroid_controller_active_allocations{resource=\"adb_port\"} %d\n", metrics.ActiveADBPorts)
	fmt.Fprintf(output, "redroid_controller_active_allocations{resource=\"project_id\"} %d\n", metrics.ActiveProjectIDs)
}

func enumCounts[T ~string](input map[T]int) map[string]int {
	result := make(map[string]int, len(input))
	for key, value := range input {
		result[string(key)] = value
	}
	return result
}

func writeEnumMetric(
	output *strings.Builder,
	name string,
	label string,
	counts map[string]int,
) {
	fmt.Fprintf(output, "# HELP redroid_controller_%s Current control-plane %s by %s.\n", name, name, label)
	fmt.Fprintf(output, "# TYPE redroid_controller_%s gauge\n", name)
	keys := make([]string, 0, len(counts))
	for key := range counts {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		fmt.Fprintf(
			output,
			"redroid_controller_%s{%s=%s} %d\n",
			name,
			label,
			strconv.Quote(key),
			counts[key],
		)
	}
}

func writeError(writer http.ResponseWriter, status int, code string) {
	writeJSON(writer, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": http.StatusText(status),
		},
	})
}

func writeJSON(writer http.ResponseWriter, status int, body any) {
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(status)
	_ = json.NewEncoder(writer).Encode(body)
}
