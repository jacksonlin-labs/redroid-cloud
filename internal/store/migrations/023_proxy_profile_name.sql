-- An editable display name for a network profile.
--
-- Every other catalog kind already has one; proxy profiles were the exception,
-- so the console showed the id under the label "配置名称" and made it read-only
-- on edit - the id is what instances reference, so it cannot move. The effect
-- was a field named "name" that could never be renamed, which is exactly what
-- an operator needs when an upstream is replaced and the old id no longer
-- describes what the profile points at.
--
-- Backfilled from the id so nothing renders blank, and unlike the id this
-- column is not referenced by anything.
ALTER TABLE proxy_profiles
    ADD COLUMN name TEXT NOT NULL DEFAULT '';

UPDATE proxy_profiles SET name = id WHERE name = '';
