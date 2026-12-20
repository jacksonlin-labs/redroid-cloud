ALTER TABLE images ADD COLUMN name TEXT NOT NULL DEFAULT '';
UPDATE images SET name = id WHERE name = '';

ALTER TABLE resource_profiles ADD COLUMN name TEXT NOT NULL DEFAULT '';
UPDATE resource_profiles
SET name = CASE id
    WHEN 'pilot-mini' THEN 'Small Phone'
    WHEN 'pilot-small' THEN 'Medium Phone'
    WHEN 'small-phone' THEN 'Small Phone'
    WHEN 'medium-phone' THEN 'Medium Phone'
    WHEN 'pixel-10' THEN 'Pixel 10'
    WHEN 'pixel-10-pro' THEN 'Pixel 10 Pro'
    WHEN 'pixel-fold' THEN 'Pixel Fold'
    ELSE id
END
WHERE name = '';
