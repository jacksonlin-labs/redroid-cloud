package inventory

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/docker"
)

const managedLabel = docker.ManagedLabel

type Runtime interface {
	Version(context.Context) (docker.Version, error)
	ListContainers(context.Context, bool) ([]docker.ContainerSummary, error)
}

type Service struct {
	runtime Runtime
	now     func() time.Time
}

type Report struct {
	GeneratedAt   time.Time       `json:"generatedAt"`
	DockerVersion string          `json:"dockerVersion"`
	DockerAPI     string          `json:"dockerApi"`
	Counts        Counts          `json:"counts"`
	Containers    []ContainerView `json:"containers"`
}

type Counts struct {
	Total          int `json:"total"`
	Managed        int `json:"managed"`
	LegacyRedroid  int `json:"legacyRedroid"`
	SupportService int `json:"supportService"`
	Other          int `json:"other"`
}

type ContainerView struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Image          string            `json:"image"`
	State          string            `json:"state"`
	Status         string            `json:"status"`
	Classification string            `json:"classification"`
	Ports          []docker.Port     `json:"ports,omitempty"`
	Mounts         []docker.Mount    `json:"mounts,omitempty"`
	IdentityLabels map[string]string `json:"identityLabels,omitempty"`
}

func NewService(runtime Runtime) *Service {
	return &Service{
		runtime: runtime,
		now:     time.Now,
	}
}

func (s *Service) Snapshot(ctx context.Context) (Report, error) {
	version, err := s.runtime.Version(ctx)
	if err != nil {
		return Report{}, err
	}
	containers, err := s.runtime.ListContainers(ctx, true)
	if err != nil {
		return Report{}, err
	}

	report := Report{
		GeneratedAt:   s.now().UTC(),
		DockerVersion: version.Version,
		DockerAPI:     version.APIVersion,
		Containers:    make([]ContainerView, 0, len(containers)),
	}
	for _, container := range containers {
		view := project(container)
		report.Containers = append(report.Containers, view)
		switch view.Classification {
		case "managed":
			report.Counts.Managed++
		case "legacy-redroid":
			report.Counts.LegacyRedroid++
		case "support-service":
			report.Counts.SupportService++
		default:
			report.Counts.Other++
		}
	}
	report.Counts.Total = len(report.Containers)

	sort.Slice(report.Containers, func(i, j int) bool {
		return report.Containers[i].Name < report.Containers[j].Name
	})
	return report, nil
}

func project(container docker.ContainerSummary) ContainerView {
	name := ""
	if len(container.Names) > 0 {
		name = strings.TrimPrefix(container.Names[0], "/")
	}

	classification := "other"
	switch {
	case container.Labels[managedLabel] == "true":
		classification = "managed"
	case strings.HasPrefix(name, "redroid-"):
		classification = "legacy-redroid"
	}

	identityLabels := make(map[string]string)
	for _, key := range []string{
		"io.redroid-controller.instance-id",
		"io.redroid-controller.image-id",
		"com.docker.compose.project",
		"com.docker.compose.service",
	} {
		if value := container.Labels[key]; value != "" {
			identityLabels[key] = value
		}
	}

	return ContainerView{
		ID:             container.ID,
		Name:           name,
		Image:          container.Image,
		State:          container.State,
		Status:         container.Status,
		Classification: classification,
		Ports:          container.Ports,
		Mounts:         container.Mounts,
		IdentityLabels: identityLabels,
	}
}
