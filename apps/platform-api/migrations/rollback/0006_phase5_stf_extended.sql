DELETE FROM feature_flags WHERE key IN (
  'workspace.logcat','workspace.screenshot','workspace.files',
  'workspace.advanced-input','stf.remote-adb','workspace.port-forward',
  'workspace.reboot','workspace.store-account','workspace.device-settings',
  'workspace.info','platform.api-tokens','stf.adb-keys',
  'platform.announcement','ui.preferences','stf.stale-device-cleanup',
  'ui.about'
);
UPDATE menus SET feature_flag = 'stf.identities'
WHERE path = '/account/adb-keys' AND feature_flag = 'stf.adb-keys';
DELETE FROM menus WHERE name_key IN ('nav.apiTokens','nav.platformSettings','nav.helpVersion');
DROP TABLE IF EXISTS device_capability_observations;
DROP TABLE IF EXISTS user_preferences;
DROP TABLE IF EXISTS api_tokens;
DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '29352ca90b5a98addbed8e1e134a6ec60cf117ad6510f393e7ae119b1eac053f'
  AND created_at = 1786492800000;
