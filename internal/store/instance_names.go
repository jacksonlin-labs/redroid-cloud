package store

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) RenameInstance(
	ctx context.Context,
	instanceID string,
	displayName string,
	now time.Time,
) error {
	if !domain.ValidIdentifier(instanceID) {
		return domain.ErrExecutionSpecNotFound
	}
	if err := domain.ValidateDisplayName(displayName); err != nil {
		return err
	}
	displayName = strings.TrimSpace(displayName)
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin instance rename: %w", err)
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `
		UPDATE instances
		SET display_name = ?, updated_at = ?, version = version + 1
		WHERE id = ?
	`, displayName, now.UTC().Format(timeLayout), instanceID)
	if err != nil {
		return fmt.Errorf("rename instance: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check instance rename: %w", err)
	}
	if affected != 1 {
		return domain.ErrExecutionSpecNotFound
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.display_name.changed",
		instanceID,
		"accepted",
		map[string]any{"displayName": displayName},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit instance rename: %w", err)
	}
	return nil
}

var _ interface {
	RenameInstance(context.Context, string, string, time.Time) error
} = (*Repository)(nil)
