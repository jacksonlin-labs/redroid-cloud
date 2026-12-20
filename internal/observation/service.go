package observation

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/inventory"
)

const instanceIDLabel = "io.redroid-controller.instance-id"

type InventorySource interface {
	Snapshot(context.Context) (inventory.Report, error)
}

type Repository interface {
	ListActiveInstanceIDs(context.Context) ([]string, error)
	SaveObservation(context.Context, Report, int) (int64, error)
}

type Report struct {
	RunID        int64            `json:"runId"`
	Inventory    inventory.Report `json:"inventory"`
	Findings     []Finding        `json:"findings"`
	ReconciledAt time.Time        `json:"reconciledAt"`
}

type Finding struct {
	Kind        string `json:"kind"`
	Severity    string `json:"severity"`
	InstanceID  string `json:"instanceId,omitempty"`
	ContainerID string `json:"containerId,omitempty"`
	Detail      string `json:"detail"`
}

type Status struct {
	Report        Report
	Available     bool
	LastError     string
	ErrorCount    uint64
	LastAttemptAt time.Time
	LastSuccessAt time.Time
}

type Service struct {
	source     InventorySource
	repository Repository
	retention  int
	now        func() time.Time
	mu         sync.RWMutex
	status     Status
	errorCount atomic.Uint64
}

func NewService(source InventorySource, repository Repository, retention int) *Service {
	return &Service{
		source:     source,
		repository: repository,
		retention:  retention,
		now:        time.Now,
	}
}

func (s *Service) Observe(ctx context.Context) (Report, error) {
	attemptedAt := s.now().UTC()
	inventoryReport, err := s.source.Snapshot(ctx)
	if err != nil {
		s.recordError(attemptedAt, err)
		return Report{}, err
	}
	instanceIDs, err := s.repository.ListActiveInstanceIDs(ctx)
	if err != nil {
		s.recordError(attemptedAt, err)
		return Report{}, err
	}
	report := Report{
		Inventory:    inventoryReport,
		Findings:     reconcile(inventoryReport, instanceIDs),
		ReconciledAt: attemptedAt,
	}
	runID, err := s.repository.SaveObservation(ctx, report, s.retention)
	if err != nil {
		s.recordError(attemptedAt, err)
		return Report{}, err
	}
	report.RunID = runID

	s.mu.Lock()
	s.status.Report = report
	s.status.Available = true
	s.status.LastError = ""
	s.status.ErrorCount = s.errorCount.Load()
	s.status.LastAttemptAt = attemptedAt
	s.status.LastSuccessAt = attemptedAt
	s.mu.Unlock()
	return report, nil
}

func (s *Service) Latest() Status {
	s.mu.RLock()
	defer s.mu.RUnlock()
	status := s.status
	status.Report.Findings = append([]Finding(nil), s.status.Report.Findings...)
	status.Report.Inventory.Containers = append(
		[]inventory.ContainerView(nil),
		s.status.Report.Inventory.Containers...,
	)
	return status
}

func (s *Service) Run(ctx context.Context, interval time.Duration, logger *slog.Logger) {
	s.observeAndLog(ctx, logger)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.observeAndLog(ctx, logger)
		}
	}
}

func (s *Service) observeAndLog(ctx context.Context, logger *slog.Logger) {
	report, err := s.Observe(ctx)
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			logger.Error("observation reconcile failed", "error", err)
		}
		return
	}
	logger.Info(
		"observation reconcile completed",
		"run_id", report.RunID,
		"containers", report.Inventory.Counts.Total,
		"findings", len(report.Findings),
	)
}

func (s *Service) recordError(attemptedAt time.Time, err error) {
	count := s.errorCount.Add(1)
	s.mu.Lock()
	s.status.LastError = err.Error()
	s.status.ErrorCount = count
	s.status.LastAttemptAt = attemptedAt
	s.mu.Unlock()
}

func reconcile(report inventory.Report, activeInstanceIDs []string) []Finding {
	active := make(map[string]struct{}, len(activeInstanceIDs))
	for _, id := range activeInstanceIDs {
		active[id] = struct{}{}
	}
	managed := make(map[string][]inventory.ContainerView)
	findings := make([]Finding, 0)

	for _, container := range report.Containers {
		if container.Classification != "managed" {
			continue
		}
		instanceID := container.IdentityLabels[instanceIDLabel]
		if instanceID == "" {
			findings = append(findings, Finding{
				Kind:        "managed-container-missing-instance-id",
				Severity:    "error",
				ContainerID: container.ID,
				Detail:      "managed container has no instance identity label",
			})
			continue
		}
		managed[instanceID] = append(managed[instanceID], container)
		if _, ok := active[instanceID]; !ok {
			findings = append(findings, Finding{
				Kind:        "orphan-managed-container",
				Severity:    "error",
				InstanceID:  instanceID,
				ContainerID: container.ID,
				Detail:      "managed container has no active database instance",
			})
		}
	}

	for instanceID, containers := range managed {
		if len(containers) > 1 {
			findings = append(findings, Finding{
				Kind:       "duplicate-managed-container",
				Severity:   "error",
				InstanceID: instanceID,
				Detail:     fmt.Sprintf("%d managed containers claim the same instance", len(containers)),
			})
		}
	}
	for _, instanceID := range activeInstanceIDs {
		if len(managed[instanceID]) == 0 {
			findings = append(findings, Finding{
				Kind:       "missing-managed-container",
				Severity:   "error",
				InstanceID: instanceID,
				Detail:     "active database instance has no managed container",
			})
		}
	}
	sort.Slice(findings, func(i, j int) bool {
		left := findings[i].Kind + findings[i].InstanceID + findings[i].ContainerID
		right := findings[j].Kind + findings[j].InstanceID + findings[j].ContainerID
		return left < right
	})
	return findings
}
