-- Device identity, split in two on purpose.
--
-- device_profiles is the shared machine template: which phone an instance
-- claims to be. Many instances can legitimately share one.
--
-- instance_identities is the half that must be unique per instance and stable
-- for its whole life. Every value is derived from seed, so a rebuild reproduces
-- the same device; regenerating them would make routine maintenance look like a
-- hardware swap to whatever the instance is signed in to.

CREATE TABLE device_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    spec_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('approved', 'deprecated', 'blocked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE instance_identities (
    instance_id TEXT PRIMARY KEY REFERENCES instances(id),
    profile_id TEXT NOT NULL REFERENCES device_profiles(id),
    -- The seed outlives reset and dies with the instance. It is the only value
    -- here that is not reproducible from the others.
    seed BLOB NOT NULL,
    serial TEXT NOT NULL,
    wifi_mac TEXT NOT NULL,
    bluetooth_mac TEXT NOT NULL,
    android_id TEXT NOT NULL,
    advertising_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX instance_identities_profile_idx
    ON instance_identities(profile_id);

ALTER TABLE instances
    ADD COLUMN device_profile_id TEXT REFERENCES device_profiles(id);

-- Seeded as 'blocked', which means unusable until an operator approves them.
-- That is deliberate: a model paired with the wrong build ID or incremental is
-- itself a detectable inconsistency, so these are starting points to be checked
-- against a real device's getprop output, not values to trust as shipped.
INSERT INTO device_profiles(
    id, name, spec_json, status, created_at, updated_at
) VALUES
    ('galaxy-s24-ultra-a14',
     'Galaxy S24 Ultra (Android 14) — 待真机校对',
     '{"brand":"samsung","manufacturer":"samsung","model":"SM-S928B",'
     || '"device":"e3q","productName":"e3qxxx","androidRelease":"14",'
     || '"buildId":"UP1A.231005.007","incremental":"S928BXXU1AXBA",'
     || '"securityPatch":"2025-09-01","socManufacturer":"Qualcomm",'
     || '"socModel":"SM8650","board":"sun","platform":"pineapple",'
     || '"serialCharset":"alnum-upper","serialLength":11,'
     || '"macPrefix":"a4:50:46"}',
     'blocked', datetime('now'), datetime('now')),
    ('galaxy-a55-a14',
     'Galaxy A55 (Android 14) — 待真机校对',
     '{"brand":"samsung","manufacturer":"samsung","model":"SM-A556B",'
     || '"device":"a55x","productName":"a55xnaxx","androidRelease":"14",'
     || '"buildId":"UP1A.231005.007","incremental":"A556BXXU1AXCA",'
     || '"securityPatch":"2025-09-01","socManufacturer":"Samsung",'
     || '"socModel":"s5e8845","board":"s5e8845","platform":"s5e8845",'
     || '"serialCharset":"alnum-upper","serialLength":11,'
     || '"macPrefix":"a4:50:46"}',
     'blocked', datetime('now'), datetime('now')),
    ('xiaomi-14-a14',
     'Xiaomi 14 (Android 14) — 待真机校对',
     '{"brand":"Xiaomi","manufacturer":"Xiaomi","model":"23127PN0CC",'
     || '"device":"houji","productName":"houji","androidRelease":"14",'
     || '"buildId":"UKQ1.231003.002","incremental":"V816.0.6.0.UNCCNXM",'
     || '"securityPatch":"2025-09-01","socManufacturer":"Qualcomm",'
     || '"socModel":"SM8650","board":"houji","platform":"pineapple",'
     || '"serialCharset":"alnum-upper","serialLength":10,'
     || '"macPrefix":"64:cc:2e"}',
     'blocked', datetime('now'), datetime('now'));
