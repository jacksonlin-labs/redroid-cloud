-- T24: recoverable HMAC secret (ciphertext) plus signed delivery attempts.
ALTER TABLE automation_webhooks
    ADD COLUMN secret_ciphertext text NOT NULL DEFAULT '';

CREATE TABLE automation_webhook_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id uuid NOT NULL REFERENCES automation_webhooks (id) ON DELETE CASCADE,
    job_id uuid NOT NULL REFERENCES automation_jobs (id) ON DELETE RESTRICT,
    event varchar(32) NOT NULL,
    idempotency_key varchar(256) NOT NULL,
    payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    status varchar(32) NOT NULL DEFAULT 'pending',
    attempt integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT automation_webhook_deliveries_event_check CHECK (
        event IN ('job.succeeded', 'job.failed', 'job.partial', 'job.cancelled')
    ),
    CONSTRAINT automation_webhook_deliveries_status_check CHECK (
        status IN ('pending', 'delivered', 'failed')
    )
);

CREATE UNIQUE INDEX automation_webhook_deliveries_idempotency_uidx
    ON automation_webhook_deliveries (idempotency_key);

CREATE INDEX automation_webhook_deliveries_due_idx
    ON automation_webhook_deliveries (status, next_attempt_at);
