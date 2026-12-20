ALTER TABLE instances ADD COLUMN display_name TEXT NOT NULL DEFAULT '';

CREATE INDEX instances_display_name_idx ON instances(display_name);
