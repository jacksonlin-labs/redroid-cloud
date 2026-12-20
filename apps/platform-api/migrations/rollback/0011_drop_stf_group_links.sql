-- Recreates the table structurally. It comes back empty: DROP TABLE took the
-- rows with it, and only a pg_dump from a release backup can bring them back.
--
-- Recreating it does not restore the feature. Rolling this back is only useful
-- ahead of rolling back 0010 as well, and that in turn only matters alongside a
-- release that still had the Bridge's group REST surface.

CREATE TABLE stf_group_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    stf_group_id varchar(255) NOT NULL,
    display_name varchar(128) NOT NULL,
    group_class varchar(32) NOT NULL,
    technical_owner_identity_id uuid NOT NULL
        REFERENCES stf_identities (id) ON DELETE RESTRICT,
    created_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    link_status varchar(16) NOT NULL DEFAULT 'pending',
    last_reconciled_at timestamptz,
    last_error_code varchar(128),
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT stf_group_links_link_status_check CHECK (
        link_status IN ('pending', 'active', 'delete_pending', 'deleted', 'conflict')
    )
);

CREATE UNIQUE INDEX stf_group_links_external_uidx ON stf_group_links (stf_group_id);

DELETE FROM drizzle.__drizzle_migrations
WHERE created_at = 1787112000000;
