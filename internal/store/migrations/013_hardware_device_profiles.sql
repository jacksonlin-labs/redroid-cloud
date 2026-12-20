ALTER TABLE resource_profiles
    ADD COLUMN boot_profile_json TEXT NOT NULL
    DEFAULT '{"width":1080,"height":2400,"dpi":420,"fps":60,"gpuMode":"guest"}';

UPDATE resource_profiles
SET boot_profile_json = CASE id
    WHEN 'pilot-mini' THEN '{"width":720,"height":1280,"dpi":320,"fps":60,"gpuMode":"guest"}'
    WHEN 'pilot-small' THEN '{"width":1080,"height":2400,"dpi":420,"fps":60,"gpuMode":"guest"}'
    ELSE boot_profile_json
END;

INSERT OR IGNORE INTO resource_profiles(
    id, cpu_millicores, memory_bytes, memory_swap_bytes,
    pids_limit, disk_bytes, inode_limit, boot_profile_json,
    status, created_at, updated_at
) VALUES
    ('small-phone', 1000, 2147483648, 2147483648, 3072, 3221225472, 600000,
     '{"width":720,"height":1280,"dpi":320,"fps":60,"gpuMode":"guest"}',
     'approved', datetime('now'), datetime('now')),
    ('medium-phone', 2000, 3221225472, 3221225472, 4096, 5368709120, 1000000,
     '{"width":1080,"height":2400,"dpi":420,"fps":60,"gpuMode":"guest"}',
     'approved', datetime('now'), datetime('now')),
    ('pixel-10', 2000, 4294967296, 4294967296, 4096, 8589934592, 1200000,
     '{"width":1080,"height":2424,"dpi":420,"fps":60,"gpuMode":"guest"}',
     'approved', datetime('now'), datetime('now')),
    ('pixel-10-pro', 4000, 6442450944, 6442450944, 6144, 10737418240, 1500000,
     '{"width":1280,"height":2856,"dpi":480,"fps":60,"gpuMode":"guest"}',
     'approved', datetime('now'), datetime('now')),
    ('pixel-fold', 4000, 6442450944, 6442450944, 6144, 10737418240, 1500000,
     '{"width":2208,"height":1840,"dpi":420,"fps":60,"gpuMode":"guest"}',
     'approved', datetime('now'), datetime('now'));
