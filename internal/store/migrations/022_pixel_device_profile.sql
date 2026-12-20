-- A profile that only the identity layer can express, seeded so the two-layer
-- path has a worked example rather than only a description of one.
--
-- Every model here contains a space, which the container command line cannot
-- carry, so creating an instance from it is refused on an image not marked as
-- having the layer. Like the others it ships 'blocked': the values below were
-- assembled from public build metadata, not read off a real handset, and a
-- model paired with the wrong build ID is itself a detectable inconsistency.
INSERT INTO device_profiles(
    id, name, spec_json, status, created_at, updated_at
) VALUES
    ('pixel-8-a14',
     'Pixel 8 (Android 14) — 需身份镜像，待真机校对',
     '{"brand":"google","manufacturer":"Google","model":"Pixel 8",'
     || '"device":"shiba","productName":"shiba","androidRelease":"14",'
     || '"buildId":"AP2A.240905.003","incremental":"12231197",'
     || '"securityPatch":"2025-09-05","socManufacturer":"Google",'
     || '"socModel":"Tensor G3","board":"shiba","platform":"shusky",'
     || '"hardware":"shiba","serialCharset":"alnum-upper","serialLength":12,'
     || '"macPrefix":"3c:28:6d"}',
     'blocked', datetime('now'), datetime('now'));
