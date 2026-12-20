package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"
)

func (r *Repository) ClaimNextQuarantineCleanup(
	ctx context.Context,
	workerID string,
	now time.Time,
	leaseDuration time.Duration,
) (domain.Quarantine, error) {
	workerID = strings.TrimSpace(workerID)
	if workerID == "" || leaseDuration <= 0 {
		return domain.Quarantine{}, errors.New("cleanup worker and lease are required")
	}
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.Quarantine{}, fmt.Errorf("begin cleanup claim: %w", err)
	}
	defer tx.Rollback()

	var result domain.Quarantine
	var status string
	var retention string
	var created string
	var replacement sql.NullInt64
	err = tx.QueryRowContext(ctx, `
		SELECT
			id, operation_id, instance_id, source_data_path,
			quarantine_path, project_id, replacement_project_id,
			status, retention_until, created_at,
			cleanup_attempt, cleanup_max_attempts, cleanup_claim_count
		FROM quarantines
		WHERE (
			status = 'moved'
			AND retention_until <= ?
			AND (cleanup_next_attempt_at IS NULL OR cleanup_next_attempt_at <= ?)
		) OR (
			status = 'cleaning'
			AND (
				(
					cleanup_lease_owner IS NULL
					AND (
						cleanup_next_attempt_at IS NULL
						OR cleanup_next_attempt_at <= ?
					)
				)
				OR cleanup_lease_until <= ?
			)
		)
		ORDER BY
			CASE status WHEN 'cleaning' THEN 0 ELSE 1 END,
			COALESCE(cleanup_next_attempt_at, retention_until),
			id
		LIMIT 1
	`,
		now.Format(timeLayout),
		now.Format(timeLayout),
		now.Format(timeLayout),
		now.Format(timeLayout),
	).Scan(
		&result.ID,
		&result.OperationID,
		&result.InstanceID,
		&result.SourceDataPath,
		&result.QuarantinePath,
		&result.ProjectID,
		&replacement,
		&status,
		&retention,
		&created,
		&result.CleanupAttempt,
		&result.CleanupMaxAttempts,
		&result.CleanupClaimCount,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Quarantine{}, domain.ErrNoQuarantineCleanup
	}
	if err != nil {
		return domain.Quarantine{}, fmt.Errorf("select cleanup claim: %w", err)
	}
	result.Status = domain.QuarantineCleaning
	if replacement.Valid {
		result.ReplacementProjectID = int(replacement.Int64)
	}
	result.RetentionUntil, err = time.Parse(timeLayout, retention)
	if err != nil {
		return domain.Quarantine{}, fmt.Errorf("parse cleanup retention: %w", err)
	}
	result.CreatedAt, err = time.Parse(timeLayout, created)
	if err != nil {
		return domain.Quarantine{}, fmt.Errorf("parse cleanup creation: %w", err)
	}
	result.CleanupLeaseUntil = now.Add(leaseDuration)

	update, err := tx.ExecContext(ctx, `
		UPDATE quarantines
		SET status = 'cleaning',
		    cleaning_started_at = COALESCE(cleaning_started_at, ?),
		    cleanup_lease_owner = ?,
		    cleanup_lease_until = ?,
		    cleanup_claim_count = cleanup_claim_count + 1
		WHERE id = ?
		  AND (
			(
				status = 'moved'
				AND retention_until <= ?
				AND (
					cleanup_next_attempt_at IS NULL
					OR cleanup_next_attempt_at <= ?
				)
			) OR (
				status = 'cleaning'
				AND (
					(
						cleanup_lease_owner IS NULL
						AND (
							cleanup_next_attempt_at IS NULL
							OR cleanup_next_attempt_at <= ?
						)
					)
					OR cleanup_lease_until <= ?
				)
			)
		  )
	`,
		now.Format(timeLayout),
		workerID,
		result.CleanupLeaseUntil.Format(timeLayout),
		result.ID,
		now.Format(timeLayout),
		now.Format(timeLayout),
		now.Format(timeLayout),
		now.Format(timeLayout),
	)
	if err != nil {
		return domain.Quarantine{}, fmt.Errorf("claim cleanup: %w", err)
	}
	affected, err := update.RowsAffected()
	if err != nil || affected != 1 {
		return domain.Quarantine{}, domain.ErrNoQuarantineCleanup
	}
	if status == string(domain.QuarantineMoved) {
		if err := insertQuarantineAudit(
			ctx,
			tx,
			"quarantine.cleaning",
			result.ID,
			"cleaning",
			map[string]any{"workerId": workerID},
			now,
		); err != nil {
			return domain.Quarantine{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.Quarantine{}, fmt.Errorf("commit cleanup claim: %w", err)
	}
	result.CleanupClaimCount++
	return result, nil
}

func (r *Repository) CompleteClaimedQuarantineCleanup(
	ctx context.Context,
	quarantineID string,
	workerID string,
	now time.Time,
) error {
	workerID = strings.TrimSpace(workerID)
	if workerID == "" {
		return errors.New("cleanup worker is required")
	}
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin claimed cleanup completion: %w", err)
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `
		UPDATE quarantines
		SET status = 'cleaned',
		    cleaned_at = ?,
		    cleanup_lease_owner = NULL,
		    cleanup_lease_until = NULL,
		    cleanup_next_attempt_at = NULL,
		    last_error = NULL
		WHERE id = ?
		  AND status = 'cleaning'
		  AND cleanup_lease_owner = ?
		  AND cleanup_lease_until > ?
	`, now.Format(timeLayout), quarantineID, workerID, now.Format(timeLayout))
	if err != nil {
		return fmt.Errorf("complete claimed cleanup: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil || affected != 1 {
		return domain.ErrQuarantineLeaseLost
	}
	if err := insertQuarantineAudit(
		ctx,
		tx,
		"quarantine.cleaned",
		quarantineID,
		"cleaned",
		map[string]any{"workerId": workerID},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit claimed cleanup completion: %w", err)
	}
	return nil
}

func (r *Repository) FailClaimedQuarantineCleanup(
	ctx context.Context,
	quarantineID string,
	workerID string,
	failure domain.StepFailure,
	retryAt time.Time,
	now time.Time,
) error {
	workerID = strings.TrimSpace(workerID)
	if strings.TrimSpace(failure.Code) == "" {
		return errors.New("cleanup failure code is required")
	}
	if workerID == "" {
		return errors.New("cleanup worker is required")
	}
	now = now.UTC()
	if failure.Retryable && !retryAt.After(now) {
		return errors.New("cleanup retry must be scheduled in the future")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin cleanup failure: %w", err)
	}
	defer tx.Rollback()
	var attempt int
	var maxAttempts int
	err = tx.QueryRowContext(ctx, `
		SELECT cleanup_attempt, cleanup_max_attempts
		FROM quarantines
		WHERE id = ?
		  AND status = 'cleaning'
		  AND cleanup_lease_owner = ?
		  AND cleanup_lease_until > ?
	`, quarantineID, workerID, now.Format(timeLayout)).Scan(
		&attempt,
		&maxAttempts,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrQuarantineLeaseLost
	}
	if err != nil {
		return fmt.Errorf("load cleanup failure: %w", err)
	}
	attempt++
	status := domain.QuarantineFailed
	var nextAttempt any
	if failure.Retryable && attempt < maxAttempts {
		status = domain.QuarantineCleaning
		nextAttempt = retryAt.UTC().Format(timeLayout)
	}
	detail := failure.Detail
	if len(detail) > 1024 {
		detail = detail[:1024]
	}
	event, err := json.Marshal(map[string]any{
		"workerId":  workerID,
		"attempt":   attempt,
		"errorCode": failure.Code,
		"retryAt":   nextAttempt,
	})
	if err != nil {
		return fmt.Errorf("encode cleanup failure audit: %w", err)
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE quarantines
		SET status = ?,
		    cleanup_attempt = ?,
		    cleanup_next_attempt_at = ?,
		    cleanup_lease_owner = NULL,
		    cleanup_lease_until = NULL,
		    last_error = ? || ': ' || ?
		WHERE id = ?
		  AND status = 'cleaning'
		  AND cleanup_lease_owner = ?
		  AND cleanup_lease_until > ?
	`,
		status,
		attempt,
		nextAttempt,
		failure.Code,
		detail,
		quarantineID,
		workerID,
		now.Format(timeLayout),
	)
	if err != nil {
		return fmt.Errorf("record cleanup failure: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil || affected != 1 {
		return domain.ErrQuarantineLeaseLost
	}
	identity := auditIdentity(ctx, "controller", "worker")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			actor, action, target_type, target_id,
			result, event_json, created_at, source
		) VALUES (?, 'quarantine.cleanup.failed',
		          'quarantine', ?, ?, ?, ?, ?)
	`,
		identity.Actor,
		quarantineID,
		status,
		string(event),
		now.Format(timeLayout),
		identity.Source,
	); err != nil {
		return fmt.Errorf("insert cleanup failure audit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit cleanup failure: %w", err)
	}
	return nil
}

func (r *Repository) RequeueFailedQuarantineCleanup(
	ctx context.Context,
	quarantineID string,
	resetFailureBudget bool,
	now time.Time,
) error {
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin failed cleanup requeue: %w", err)
	}
	defer tx.Rollback()
	var status string
	err = tx.QueryRowContext(ctx, `
		SELECT status FROM quarantines WHERE id = ?
	`, quarantineID).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrQuarantineNotFound
	}
	if err != nil {
		return fmt.Errorf("load failed cleanup: %w", err)
	}
	if status != string(domain.QuarantineFailed) {
		return domain.ErrQuarantineState
	}
	attemptExpression := "cleanup_attempt"
	if resetFailureBudget {
		attemptExpression = "0"
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE quarantines
		SET status = 'cleaning',
		    cleanup_attempt = `+attemptExpression+`,
		    cleanup_next_attempt_at = ?,
		    cleanup_lease_owner = NULL,
		    cleanup_lease_until = NULL,
		    last_error = NULL
		WHERE id = ? AND status = 'failed'
	`, now.Format(timeLayout), quarantineID)
	if err != nil {
		return fmt.Errorf("requeue failed cleanup: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ErrQuarantineState
	}
	if err := insertQuarantineAudit(
		ctx,
		tx,
		"quarantine.cleanup.requeued",
		quarantineID,
		"cleaning",
		map[string]any{"resetFailureBudget": resetFailureBudget},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit failed cleanup requeue: %w", err)
	}
	return nil
}
