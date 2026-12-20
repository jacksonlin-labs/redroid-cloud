-- Drop the STF group link table.
--
-- Migration 0010 kept it deliberately: groups had moved to Postgres but the
-- Bridge could still reach STF's group REST API, so the move was reversible.
-- That surface is gone now — the Bridge has no group routes, the REST client has
-- no group methods, and the platform asks STF only for devices, users and the
-- acting identity's own ADB keys. There is nothing left that could write a link
-- row, so keeping the table only preserves nine Phase 3/6 acceptance fixtures.
--
-- The rows are not lost: platform_audit_events carries the real trail, and every
-- release backup holds a full pg_dump.

DROP TABLE IF EXISTS stf_group_links;
