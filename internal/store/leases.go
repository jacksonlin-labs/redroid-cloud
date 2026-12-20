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

func (r *Repository) CreateLease(
	ctx context.Context,
	input domain.LeaseInput,
) error {
	if err := input.Validate(); err != nil {
		return err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin lease creation: %w", err)
	}
	defer tx.Rollback()
	var desired string
	err = tx.QueryRowContext(
		ctx,
		"SELECT desired_state FROM instances WHERE id = ?",
		input.InstanceID,
	).Scan(&desired)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrExecutionSpecNotFound
	}
	if err != nil {
		return fmt.Errorf("load leased instance: %w", err)
	}
	if desired == string(domain.DesiredDeleted) {
		return domain.ErrLeaseState
	}
	result, err := tx.ExecContext(ctx, `
		INSERT INTO instance_leases(
			instance_id, expires_at, max_expires_at,
			reclaim_policy, status, created_at, updated_at
		) VALUES (?, ?, ?, ?, 'active', ?, ?)
		ON CONFLICT(instance_id) DO NOTHING
	`,
		input.InstanceID,
		input.ExpiresAt.UTC().Format(timeLayout),
		input.MaxExpiresAt.UTC().Format(timeLayout),
		input.ReclaimPolicy,
		input.CreatedAt.UTC().Format(timeLayout),
		input.CreatedAt.UTC().Format(timeLayout),
	)
	if err != nil {
		return fmt.Errorf("insert instance lease: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("instance lease rows: %w", err)
	}
	if affected == 0 {
		var expires string
		var maximum string
		var policy string
		if err := tx.QueryRowContext(ctx, `
			SELECT expires_at, max_expires_at, reclaim_policy
			FROM instance_leases WHERE instance_id = ?
		`, input.InstanceID).Scan(&expires, &maximum, &policy); err != nil {
			return fmt.Errorf("load existing lease: %w", err)
		}
		if expires != input.ExpiresAt.UTC().Format(timeLayout) ||
			maximum != input.MaxExpiresAt.UTC().Format(timeLayout) ||
			policy != string(input.ReclaimPolicy) {
			return domain.ErrLeaseState
		}
		return nil
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.lease.created",
		input.InstanceID,
		"active",
		map[string]any{
			"expiresAt":     input.ExpiresAt.UTC(),
			"maxExpiresAt":  input.MaxExpiresAt.UTC(),
			"reclaimPolicy": input.ReclaimPolicy,
		},
		input.CreatedAt,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit lease creation: %w", err)
	}
	return nil
}

func (r *Repository) EnsureLease(
	ctx context.Context,
	input domain.LeaseInput,
) (domain.LeaseInput, error) {
	err := r.CreateLease(ctx, input)
	if err == nil {
		return input, nil
	}
	if !errors.Is(err, domain.ErrLeaseState) {
		return domain.LeaseInput{}, err
	}
	var result domain.LeaseInput
	var expires string
	var maximum string
	var created string
	err = r.db.QueryRowContext(ctx, `
		SELECT
			instance_id, expires_at, max_expires_at,
			reclaim_policy, created_at
		FROM instance_leases WHERE instance_id = ?
	`, input.InstanceID).Scan(
		&result.InstanceID,
		&expires,
		&maximum,
		&result.ReclaimPolicy,
		&created,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.LeaseInput{}, domain.ErrLeaseState
	}
	if err != nil {
		return domain.LeaseInput{}, fmt.Errorf("load ensured lease: %w", err)
	}
	result.ExpiresAt, err = time.Parse(timeLayout, expires)
	if err != nil {
		return domain.LeaseInput{}, fmt.Errorf("parse ensured lease expiry: %w", err)
	}
	result.MaxExpiresAt, err = time.Parse(timeLayout, maximum)
	if err != nil {
		return domain.LeaseInput{}, fmt.Errorf("parse ensured maximum: %w", err)
	}
	result.CreatedAt, err = time.Parse(timeLayout, created)
	if err != nil {
		return domain.LeaseInput{}, fmt.Errorf("parse ensured creation: %w", err)
	}
	return result, nil
}

func (r *Repository) RenewLease(
	ctx context.Context,
	instanceID string,
	expiresAt time.Time,
	now time.Time,
) error {
	now = now.UTC()
	expiresAt = expiresAt.UTC()
	if !expiresAt.After(now) {
		return errors.New("renewed lease must expire in the future")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin lease renewal: %w", err)
	}
	defer tx.Rollback()
	var maximumText string
	var status string
	err = tx.QueryRowContext(ctx, `
		SELECT max_expires_at, status
		FROM instance_leases WHERE instance_id = ?
	`, instanceID).Scan(&maximumText, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrLeaseNotFound
	}
	if err != nil {
		return fmt.Errorf("load lease renewal: %w", err)
	}
	maximum, err := time.Parse(timeLayout, maximumText)
	if err != nil {
		return fmt.Errorf("parse maximum lease expiry: %w", err)
	}
	if expiresAt.After(maximum) ||
		(status != string(domain.LeaseActive) && status != string(domain.LeaseGrace)) {
		return domain.ErrLeaseState
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE instance_leases
		SET expires_at = ?,
		    grace_until = NULL,
		    status = 'active',
		    reaper_owner = NULL,
		    reaper_lease_until = NULL,
		    reaper_next_attempt_at = NULL,
		    last_error = NULL,
		    updated_at = ?
		WHERE instance_id = ?
		  AND status IN ('active', 'grace')
	`, expiresAt.Format(timeLayout), now.Format(timeLayout), instanceID)
	if err != nil {
		return fmt.Errorf("renew instance lease: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ErrLeaseState
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.lease.renewed",
		instanceID,
		"active",
		map[string]any{"expiresAt": expiresAt},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit lease renewal: %w", err)
	}
	return nil
}

func (r *Repository) ClaimNextExpiredLease(
	ctx context.Context,
	workerID string,
	now time.Time,
	leaseDuration time.Duration,
) (domain.ClaimedLease, error) {
	workerID = strings.TrimSpace(workerID)
	if workerID == "" || leaseDuration <= 0 {
		return domain.ClaimedLease{}, errors.New("reaper worker and lease are required")
	}
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.ClaimedLease{}, fmt.Errorf("begin expired lease claim: %w", err)
	}
	defer tx.Rollback()
	var result domain.ClaimedLease
	var expires string
	var maximum string
	var grace sql.NullString
	var policy string
	var status string
	err = tx.QueryRowContext(ctx, `
		SELECT
			instance_leases.instance_id,
			allocations.adb_port,
			instances.publish,
			instance_leases.expires_at,
			instance_leases.max_expires_at,
			instance_leases.grace_until,
			instance_leases.reclaim_policy,
			instance_leases.status,
			instance_leases.reaper_attempt,
			instance_leases.reaper_claim_count
		FROM instance_leases
		JOIN instances ON instances.id = instance_leases.instance_id
		JOIN allocations
		  ON allocations.instance_id = instance_leases.instance_id
		 AND allocations.adb_released_at IS NULL
		WHERE (
			(instance_leases.status = 'active' AND instance_leases.expires_at <= ?)
			OR (
				instance_leases.status = 'grace'
				AND instance_leases.grace_until IS NOT NULL
				AND instance_leases.grace_until <= ?
			)
		)
		  AND (
			instance_leases.reaper_next_attempt_at IS NULL
			OR instance_leases.reaper_next_attempt_at <= ?
		  )
		  AND (
			instance_leases.reaper_owner IS NULL
			OR instance_leases.reaper_lease_until <= ?
		  )
		ORDER BY
			CASE instance_leases.status WHEN 'grace' THEN 0 ELSE 1 END,
			COALESCE(instance_leases.grace_until, instance_leases.expires_at),
			instance_leases.instance_id
		LIMIT 1
	`,
		now.Format(timeLayout),
		now.Format(timeLayout),
		now.Format(timeLayout),
		now.Format(timeLayout),
	).Scan(
		&result.InstanceID,
		&result.ADBPort,
		&result.Publish,
		&expires,
		&maximum,
		&grace,
		&policy,
		&status,
		&result.ReaperAttempt,
		&result.ReaperClaimCount,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ClaimedLease{}, domain.ErrNoOperation
	}
	if err != nil {
		return domain.ClaimedLease{}, fmt.Errorf("select expired lease: %w", err)
	}
	result.ExpiresAt, err = time.Parse(timeLayout, expires)
	if err != nil {
		return domain.ClaimedLease{}, fmt.Errorf("parse lease expiry: %w", err)
	}
	result.MaxExpiresAt, err = time.Parse(timeLayout, maximum)
	if err != nil {
		return domain.ClaimedLease{}, fmt.Errorf("parse maximum lease expiry: %w", err)
	}
	if grace.Valid {
		result.GraceUntil, err = time.Parse(timeLayout, grace.String)
		if err != nil {
			return domain.ClaimedLease{}, fmt.Errorf("parse lease grace: %w", err)
		}
	}
	result.ReclaimPolicy = domain.ReclaimPolicy(policy)
	result.Status = domain.LeaseStatus(status)
	result.ReaperLeaseUntil = now.Add(leaseDuration)
	update, err := tx.ExecContext(ctx, `
		UPDATE instance_leases
		SET reaper_owner = ?,
		    reaper_lease_until = ?,
		    reaper_claim_count = reaper_claim_count + 1,
		    updated_at = ?
		WHERE instance_id = ?
		  AND (
			reaper_owner IS NULL
			OR reaper_lease_until <= ?
		  )
	`,
		workerID,
		result.ReaperLeaseUntil.Format(timeLayout),
		now.Format(timeLayout),
		result.InstanceID,
		now.Format(timeLayout),
	)
	if err != nil {
		return domain.ClaimedLease{}, fmt.Errorf("claim expired lease: %w", err)
	}
	if affected, rowsErr := update.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ClaimedLease{}, domain.ErrNoOperation
	}
	if err := tx.Commit(); err != nil {
		return domain.ClaimedLease{}, fmt.Errorf("commit expired lease claim: %w", err)
	}
	result.ReaperClaimCount++
	return result, nil
}

func (r *Repository) DeferClaimedLeaseForGrace(
	ctx context.Context,
	instanceID string,
	workerID string,
	graceUntil time.Time,
	now time.Time,
) error {
	if !graceUntil.After(now) {
		return errors.New("lease grace must end in the future")
	}
	return r.finishLeaseClaim(
		ctx,
		instanceID,
		workerID,
		now,
		`
			status = 'grace',
			grace_until = ?,
			reaper_owner = NULL,
			reaper_lease_until = NULL,
			reaper_next_attempt_at = NULL,
			last_error = NULL
		`,
		"instance.lease.grace.started",
		"grace",
		graceUntil.UTC().Format(timeLayout),
	)
}

func (r *Repository) RetryClaimedLease(
	ctx context.Context,
	instanceID string,
	workerID string,
	failure string,
	retryAt time.Time,
	now time.Time,
) error {
	if strings.TrimSpace(failure) == "" || !retryAt.After(now) {
		return errors.New("lease retry input is invalid")
	}
	if len(failure) > 1024 {
		failure = failure[:1024]
	}
	return r.finishLeaseClaim(
		ctx,
		instanceID,
		workerID,
		now,
		`
			reaper_attempt = reaper_attempt + 1,
			reaper_next_attempt_at = ?,
			reaper_owner = NULL,
			reaper_lease_until = NULL,
			last_error = ?
		`,
		"instance.lease.reaper.retry",
		"retry",
		retryAt.UTC().Format(timeLayout),
		failure,
	)
}

func (r *Repository) ScheduleClaimedLeaseReclaim(
	ctx context.Context,
	claim domain.ClaimedLease,
	workerID string,
	operationID string,
	now time.Time,
) error {
	if strings.TrimSpace(operationID) == "" {
		return errors.New("reclaim operation ID is required")
	}
	operationType := domain.OperationStop
	resetData := false
	switch claim.ReclaimPolicy {
	case domain.ReclaimStop:
	case domain.ReclaimDelete:
		operationType = domain.OperationDelete
	case domain.ReclaimResetThenStop:
		operationType = domain.OperationReclaim
		resetData = true
	default:
		return domain.ErrLeaseState
	}
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin lease reclaim scheduling: %w", err)
	}
	defer tx.Rollback()
	var owned int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM instance_leases
		WHERE instance_id = ?
		  AND status IN ('active', 'grace')
		  AND reaper_owner = ?
		  AND reaper_lease_until > ?
	`, claim.InstanceID, workerID, now.Format(timeLayout)).Scan(&owned); err != nil {
		return fmt.Errorf("validate reaper lease: %w", err)
	}
	if owned != 1 {
		return domain.ErrReaperLeaseLost
	}
	var active int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM operations
		WHERE instance_id = ?
		  AND status IN ('queued', 'running', 'retry')
	`, claim.InstanceID).Scan(&active); err != nil {
		return fmt.Errorf("check active instance operation: %w", err)
	}
	if active != 0 {
		return domain.ErrInstanceBusy
	}
	options, err := json.Marshal(operationOptions{
		ResetData: resetData,
		Publish:   claim.Publish,
	})
	if err != nil {
		return fmt.Errorf("encode reclaim operation: %w", err)
	}
	idempotencyKey := fmt.Sprintf(
		"lease-reclaim-%s-%d",
		claim.InstanceID,
		claim.ExpiresAt.Unix(),
	)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO operations(
			id, instance_id, operation_type, status,
			idempotency_key, request_hash, request_json,
			current_step, created_at, updated_at
		) VALUES (?, ?, ?, 'queued', ?, ?, ?, 'lease_expired', ?, ?)
	`,
		operationID,
		claim.InstanceID,
		operationType,
		idempotencyKey,
		idempotencyKey,
		string(options),
		now.Format(timeLayout),
		now.Format(timeLayout),
	); err != nil {
		return fmt.Errorf("insert reclaim operation: %w", err)
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE instance_leases
		SET status = 'reclaiming',
		    reaper_owner = NULL,
		    reaper_lease_until = NULL,
		    reaper_next_attempt_at = NULL,
		    last_error = NULL,
		    updated_at = ?
		WHERE instance_id = ?
		  AND reaper_owner = ?
		  AND reaper_lease_until > ?
	`,
		now.Format(timeLayout),
		claim.InstanceID,
		workerID,
		now.Format(timeLayout),
	)
	if err != nil {
		return fmt.Errorf("mark lease reclaiming: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ErrReaperLeaseLost
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		"instance.lease.reclaim.scheduled",
		claim.InstanceID,
		"reclaiming",
		map[string]any{
			"operationId": operationID,
			"policy":      claim.ReclaimPolicy,
			"forced":      claim.Status == domain.LeaseGrace,
		},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit lease reclaim scheduling: %w", err)
	}
	return nil
}

func (r *Repository) MarkLeaseReclaimed(
	ctx context.Context,
	instanceID string,
	now time.Time,
) error {
	result, err := r.db.ExecContext(ctx, `
		UPDATE instance_leases
		SET status = 'reclaimed',
		    updated_at = ?
		WHERE instance_id = ? AND status = 'reclaiming'
	`, now.UTC().Format(timeLayout), instanceID)
	if err != nil {
		return fmt.Errorf("mark lease reclaimed: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("mark lease reclaimed rows: %w", err)
	}
	if affected == 0 {
		return nil
	}
	return nil
}

func (r *Repository) finishLeaseClaim(
	ctx context.Context,
	instanceID string,
	workerID string,
	now time.Time,
	setClause string,
	action string,
	resultState string,
	args ...any,
) error {
	now = now.UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin lease claim completion: %w", err)
	}
	defer tx.Rollback()
	queryArgs := append([]any{}, args...)
	queryArgs = append(
		queryArgs,
		now.Format(timeLayout),
		instanceID,
		workerID,
		now.Format(timeLayout),
	)
	result, err := tx.ExecContext(ctx, `
		UPDATE instance_leases
		SET `+setClause+`,
		    updated_at = ?
		WHERE instance_id = ?
		  AND reaper_owner = ?
		  AND reaper_lease_until > ?
	`, queryArgs...)
	if err != nil {
		return fmt.Errorf("finish lease claim: %w", err)
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil || affected != 1 {
		return domain.ErrReaperLeaseLost
	}
	if err := insertInstanceAudit(
		ctx,
		tx,
		action,
		instanceID,
		resultState,
		map[string]any{},
		now,
	); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit lease claim completion: %w", err)
	}
	return nil
}
