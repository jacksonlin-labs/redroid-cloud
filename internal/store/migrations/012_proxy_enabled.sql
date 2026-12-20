ALTER TABLE proxy_profiles
ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1));

UPDATE proxy_profiles
SET enabled = CASE WHEN status = 'approved' THEN 1 ELSE 0 END;
