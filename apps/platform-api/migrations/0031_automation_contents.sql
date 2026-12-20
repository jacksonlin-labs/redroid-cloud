-- Automation content: an APK or file uploaded to the platform for jobs, not
-- through a device's control session. Bytes live on disk under the artifact
-- directory; the worker streams them to the bridge once per target device, so
-- one upload can be installed on every instance in a batch job.
CREATE TABLE automation_contents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    kind varchar(16) NOT NULL CHECK (kind IN ('apk', 'file')),
    file_name varchar(255) NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes > 0),
    sha256 char(64) NOT NULL,
    storage_key varchar(512) NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX automation_contents_owner_idx
    ON automation_contents (owner_user_id, created_at DESC);

CREATE INDEX automation_contents_expiry_idx
    ON automation_contents (expires_at);
