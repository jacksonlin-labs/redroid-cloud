-- Narrowing the vocabulary again fails if any event already records 'canceled',
-- which is the correct behaviour: those rows are real audit history and must not
-- be rewritten to make a constraint fit. Delete or reclassify them deliberately
-- first if this rollback is genuinely wanted.

ALTER TABLE platform_audit_events
    DROP CONSTRAINT platform_audit_events_result_check;

ALTER TABLE platform_audit_events
    ADD CONSTRAINT platform_audit_events_result_check
    CHECK (result IN ('requested', 'succeeded', 'failed', 'denied'));

DELETE FROM drizzle.__drizzle_migrations
WHERE created_at = 1787115600000;
