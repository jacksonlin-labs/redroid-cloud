package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) SetPublicationState(
	ctx context.Context,
	instanceID string,
	state domain.PublicationState,
	now time.Time,
) error {
	if !state.Valid() {
		return errors.New("publication state is invalid")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin publication transition: %w", err)
	}
	defer tx.Rollback()
	var current string
	err = tx.QueryRowContext(
		ctx,
		"SELECT publication_state FROM instances WHERE id = ?",
		instanceID,
	).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return fmt.Errorf("load publication state: %w", err)
	}
	if current == string(state) {
		return nil
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE instances
		SET publication_state = ?,
		    version = version + 1,
		    updated_at = ?
		WHERE id = ? AND publication_state = ?
	`, state, now.UTC().Format(timeLayout), instanceID, current)
	if err != nil {
		return fmt.Errorf("update publication state: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return errors.New("publication state changed concurrently")
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.publication.changed",
		instanceID,
		string(state),
		map[string]any{"from": current, "to": state},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit publication transition: %w", err)
	}
	return nil
}

func insertInstanceAudit(
	ctx context.Context,
	tx *sql.Tx,
	action string,
	instanceID string,
	result string,
	event map[string]any,
	now time.Time,
) error {
	body, err := json.Marshal(auditEvent(ctx, event))
	if err != nil {
		return fmt.Errorf("encode instance audit: %w", err)
	}
	identity := auditIdentity(ctx, "controller-worker", "worker")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, ?, 'instance', ?, ?, ?, ?, ?)
	`,
		identity.Actor,
		action,
		instanceID,
		result,
		string(body),
		now.UTC().Format(timeLayout),
		identity.Source,
	); err != nil {
		return fmt.Errorf("insert instance audit: %w", err)
	}
	return nil
}
