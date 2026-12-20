-- Replace the pac proxy mode with socks5.
--
-- PAC stopped meaning anything when egress moved to the host router (ADR-014).
-- A PAC file is an instruction for a client to follow, and there is no longer a
-- client in the path: the route is chosen on the host from the container's
-- source address. A pac profile could not be rendered into an outbound at all,
-- so any instance referencing one fell through to the router's fail-closed
-- default and simply had no network - while the console still offered it.
--
-- socks5 is what belongs in that slot instead. It is an outbound the router
-- dials natively, and unlike an http outbound it can carry UDP, which is the
-- prerequisite for the TPROXY work.
--
-- SQLite cannot alter a CHECK constraint, so the table is rebuilt the same way
-- 005 rebuilt allocations. There is deliberately no conversion for existing pac
-- rows: there is no correct target mode for one, and silently turning it into
-- something else would change where an instance's traffic goes. If any exist the
-- INSERT below fails on the new CHECK, which is the signal to decide what each
-- one should become before migrating.

-- instances.proxy_profile_id references this table, so the drop below leaves a
-- dangling reference until the rename puts a table of the same name back. The
-- migration runner turns foreign keys off around the whole pass for exactly this
-- and re-runs foreign_key_check afterwards, so the window is checked, not
-- assumed.
CREATE TABLE proxy_profiles_v2 (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK(mode IN ('none', 'http', 'socks5')),
    config_json TEXT NOT NULL,
    secret_reference TEXT,
    status TEXT NOT NULL CHECK(status IN ('approved', 'deprecated', 'blocked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1))
);

INSERT INTO proxy_profiles_v2(
    id, mode, config_json, secret_reference, status, created_at, updated_at,
    enabled
)
SELECT
    id, mode, config_json, secret_reference, status, created_at, updated_at,
    enabled
FROM proxy_profiles;

DROP TABLE proxy_profiles;

ALTER TABLE proxy_profiles_v2 RENAME TO proxy_profiles;
