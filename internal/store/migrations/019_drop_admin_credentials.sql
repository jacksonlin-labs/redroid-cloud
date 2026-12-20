-- The legacy Controller admin console was retired: its embedded SPA, its
-- /admin routes and its cookie session store are gone, and the platform
-- reaches this API with a bearer token only. Leaving the table behind would
-- leave a password hash for a console that no longer exists.
DROP TABLE IF EXISTS admin_credentials;
