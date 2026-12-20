-- Product groups and bookings move out of STF.
--
-- STF's group model never gated device access: acquiring control sets device
-- ownership directly and reads no group. The only thing the REST round trip
-- bought was a second source of truth, kept alive by RethinkDB.
--
-- STF's own root group ("Common") is untouched. Every device belongs to it and
-- every platform identity is a member of it, which is what STF needs to publish
-- and control a device. Only the groups the platform created on top of it move.

CREATE TABLE platform_groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name varchar(50) NOT NULL,
    group_class varchar(32) NOT NULL,
    state varchar(16) NOT NULL DEFAULT 'pending',
    start_at timestamptz,
    stop_at timestamptz,
    repetitions integer NOT NULL DEFAULT 0,
    display_time_zone varchar(64) NOT NULL DEFAULT 'UTC',
    created_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- A schedule is present or absent as a whole, and must move forward.
    CONSTRAINT platform_groups_schedule_paired CHECK (
        (start_at IS NULL) = (stop_at IS NULL)
    ),
    CONSTRAINT platform_groups_schedule_ordered CHECK (
        start_at IS NULL OR stop_at > start_at
    )
);

CREATE INDEX platform_groups_created_by_idx ON platform_groups (created_by_user_id);
CREATE INDEX platform_groups_class_idx ON platform_groups (group_class);
-- Names are unique among groups that still exist; a deleted name is reusable.
CREATE UNIQUE INDEX platform_groups_live_name_uidx
    ON platform_groups (name) WHERE deleted_at IS NULL;

CREATE TABLE platform_group_instances (
    group_id uuid NOT NULL REFERENCES platform_groups (id) ON DELETE CASCADE,
    -- Controller instance id, not an STF serial: serials come from a port pool
    -- and are reassigned when an instance is recreated.
    controller_instance_id varchar(255) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, controller_instance_id)
);

CREATE INDEX platform_group_instances_instance_idx
    ON platform_group_instances (controller_instance_id);

CREATE TABLE platform_group_members (
    group_id uuid NOT NULL REFERENCES platform_groups (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX platform_group_members_user_idx ON platform_group_members (user_id);

-- No data is carried over. Every stf_group_links row is a leftover Phase 3 or
-- Phase 6 acceptance fixture (p3-*, phase6-*), and the STF groups four of them
-- still point at were deleted long ago — the live RethinkDB holds exactly one
-- group, the built-in "Common". The table itself stays until the STF group REST
-- surface is removed from the Bridge, so the retirement is reversible.
-- 'deleted' rather than a new status: link_status carries a CHECK constraint
-- and widening it for a table that is on its way out would be the wrong trade.
UPDATE stf_group_links
SET link_status = 'deleted',
    deleted_at = COALESCE(deleted_at, now()),
    updated_at = now()
WHERE deleted_at IS NULL;
