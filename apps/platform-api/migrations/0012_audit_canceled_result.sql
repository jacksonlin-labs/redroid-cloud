-- Let an audit event record that an action was canceled.
--
-- The Bridge has reported `result: "canceled"` for `app.install.cancel` since
-- Phase 4, and the platform's request schema accepts it, but platform_audit_events
-- has allowed only requested/succeeded/failed/denied since migration 0001. Every
-- cancelled APK install therefore failed the CHECK, and the audit endpoint
-- answered 500 — 24 of them in six hours on the LAN host.
--
-- Widening the vocabulary is the right direction rather than mapping cancelled
-- onto failed: a user who aborts their own upload did not experience a failure,
-- and an audit trail that cannot tell the two apart is misleading precisely
-- where it matters.

ALTER TABLE platform_audit_events
    DROP CONSTRAINT platform_audit_events_result_check;

ALTER TABLE platform_audit_events
    ADD CONSTRAINT platform_audit_events_result_check
    CHECK (result IN ('requested', 'succeeded', 'failed', 'denied', 'canceled'));
