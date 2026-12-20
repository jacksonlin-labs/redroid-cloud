package store

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/observation"
)

type Repository struct {
	db *sql.DB
}

func NewRepository(db *sql.DB) *Repository {
	return &Repository{db: db}
}

func (r *Repository) ListActiveInstanceIDs(ctx context.Context) ([]string, error) {
	rows, err := r.db.QueryContext(
		ctx,
		"SELECT id FROM instances WHERE desired_state <> 'deleted' ORDER BY id",
	)
	if err != nil {
		return nil, fmt.Errorf("list active instances: %w", err)
	}
	defer rows.Close()

	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan active instance: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate active instances: %w", err)
	}
	return ids, nil
}

func (r *Repository) SaveObservation(
	ctx context.Context,
	report observation.Report,
	retention int,
) (int64, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin observation: %w", err)
	}
	defer tx.Rollback()

	result, err := tx.ExecContext(ctx, `
		INSERT INTO inventory_runs(
			observed_at, docker_version, docker_api,
			total_count, managed_count, legacy_redroid_count,
			support_service_count, other_count, finding_count, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		report.Inventory.GeneratedAt.Format(timeLayout),
		report.Inventory.DockerVersion,
		report.Inventory.DockerAPI,
		report.Inventory.Counts.Total,
		report.Inventory.Counts.Managed,
		report.Inventory.Counts.LegacyRedroid,
		report.Inventory.Counts.SupportService,
		report.Inventory.Counts.Other,
		len(report.Findings),
		report.ReconciledAt.Format(timeLayout),
	)
	if err != nil {
		return 0, fmt.Errorf("insert inventory run: %w", err)
	}
	runID, err := result.LastInsertId()
	if err != nil {
		return 0, fmt.Errorf("inventory run id: %w", err)
	}

	for _, container := range report.Inventory.Containers {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO inventory_containers(
				run_id, container_id, name, image, state, status,
				classification, instance_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''))
		`,
			runID,
			container.ID,
			container.Name,
			container.Image,
			container.State,
			container.Status,
			container.Classification,
			container.IdentityLabels["io.redroid-controller.instance-id"],
		); err != nil {
			return 0, fmt.Errorf("insert inventory container %s: %w", container.ID, err)
		}
	}
	for _, finding := range report.Findings {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reconcile_findings(
				run_id, kind, severity, instance_id, container_id, detail
			) VALUES (?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?)
		`,
			runID,
			finding.Kind,
			finding.Severity,
			finding.InstanceID,
			finding.ContainerID,
			finding.Detail,
		); err != nil {
			return 0, fmt.Errorf("insert reconcile finding: %w", err)
		}
	}

	if retention > 0 {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM inventory_runs
			WHERE id NOT IN (
				SELECT id FROM inventory_runs ORDER BY id DESC LIMIT ?
			)
		`, retention); err != nil {
			return 0, fmt.Errorf("prune inventory history: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit observation: %w", err)
	}
	return runID, nil
}

const timeLayout = "2006-01-02T15:04:05.999999999Z07:00"
