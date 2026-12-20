/**
 * The workspace's quick-launch buttons and what each opens. One table for the
 * bridge (the live button) and the platform (a recorded `system.open` script
 * step), so a replay does exactly what the click did.
 */
export const SETTINGS_SHORTCUT_IDS = [
  "system-settings",
  "wifi",
  "app-list",
  "permissions",
  "developer-options",
  "app-store",
  "browser",
  "files",
] as const;

export type SettingsShortcutId = (typeof SETTINGS_SHORTCUT_IDS)[number];

export const settingsShortcutTargets = {
  "app-store": {
    intent:
      "-a android.intent.action.MAIN -c android.intent.category.APP_MARKET",
    missing: "该设备未安装应用商店",
  },
  browser: {
    packageName: "org.chromium.webview_shell",
    missing: "该设备未安装浏览器",
  },
  files: {
    packageName: "com.android.documentsui",
    missing: "该设备未安装文件管理器",
  },
  "system-settings": { intent: "-a android.settings.SETTINGS" },
  "developer-options": {
    intent: "-a android.settings.APPLICATION_DEVELOPMENT_SETTINGS",
    requiresDeveloperMode: true,
  },
  "app-list": { intent: "-a android.settings.MANAGE_APPLICATIONS_SETTINGS" },
  permissions: { intent: "-a android.intent.action.MANAGE_PERMISSIONS" },
  wifi: { intent: "-a android.settings.WIFI_SETTINGS" },
} as const satisfies Record<
  SettingsShortcutId,
  {
    intent?: string;
    packageName?: string;
    missing?: string;
    requiresDeveloperMode?: boolean;
  }
>;

/**
 * `settings get` prints `null` when the flag was never written, which is the
 * state of a stock image where the user has not tapped the build number yet.
 */
export const developerModeEnabled = (output: string) =>
  output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1) === "1";
