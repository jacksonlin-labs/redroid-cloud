# Platform API Phase 1 identity boundary

This Node 22 service owns PostgreSQL identity, RBAC, opaque browser sessions,
login events, audit events, and the audit outbox. It does not access Controller
SQLite, STF RethinkDB, Docker, or ADB. The browser receives only a Secure,
HttpOnly, SameSite=Lax `__Host-redroid_session` cookie; plaintext session values
are hashed before persistence. Run migrations before the environment-only seed.

Phase 1 also owns shared hashed login-rate buckets and terminal session cleanup.
Run `pnpm --filter @redroid/platform-api db:cleanup-sessions` from a singleton
scheduler, or use the bounded cleanup interval in the API process. Backup,
restore-to-new-database, previous-to-latest, and ledger-aware rollback procedures
are documented in `docs/platform/postgresql-backup-restore.md`.
