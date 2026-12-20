/**
 * Launching an app's launcher activity so that it is really in front.
 *
 * `monkey -p <pkg> -c android.intent.category.LAUNCHER 1` exits 0 and reports
 * nothing useful on reDroid — the bridge found it aborts on the default
 * SYS_KEYS factor before injecting, since the images have no physical keys —
 * so a tool built on it said "launched" while the launcher stayed in front
 * (seen on LAN in an Agent run and in the script materialized from it). The
 * workspace already resolved the activity and used `am start`; this is that,
 * shared, with `-W` so the device says whether the activity came up.
 */

import { assertPackageName } from "@redroid/device-port";

const COMPONENT = /^([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)$/;

export const launcherResolveCommand = (packageName: string): string =>
  `cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${assertPackageName(packageName)}`;

/**
 * The component printed on the last line of `resolve-activity --brief`, when
 * it belongs to the package. Anything else ("No activity found", a chooser)
 * means there is nothing to launch.
 */
export const parseLauncherComponent = (
  output: string,
  packageName: string,
): string | null => {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines[lines.length - 1] ?? "";
  const match = COMPONENT.exec(last);
  if (!match || match[1] !== packageName) return null;
  return last;
};

export type LaunchOptions = {
  /**
   * Clear the app's task first, so it opens on its root screen. Without it
   * `am start` brings the existing task forward on whatever page it was left
   * on, and a replayed script that expects the home screen times out.
   */
  clearTask?: boolean;
};

export const amStartCommand = (
  component: string,
  options: LaunchOptions = {},
): string => {
  if (!COMPONENT.test(component))
    throw new Error(`不是有效的启动组件：${component}`);
  const clear = options.clearTask ? " --activity-clear-task" : "";
  // Single quotes keep a `$` in an inner-class name literal.
  return `am start -W${clear} -n '${component}' 2>&1`;
};

/** Null when the device reports the activity up; otherwise why not. */
export const launchFailure = (output: string): string | null => {
  if (/^\s*Status:\s*ok\b/m.test(output)) return null;
  // Already the top-most instance: the intent was delivered, it is in front.
  if (/Warning: Activity not started, intent has been delivered/.test(output))
    return null;
  const error = /^\s*(Error[^\n]*)/m.exec(output)?.[1];
  if (error) return error.trim();
  if (/\bSecurityException\b/.test(output)) return "启动组件未导出";
  return `设备未确认启动结果：${output.replace(/\s+/g, " ").trim().slice(0, 200)}`;
};

export type ShellRunner = (command: string) => Promise<{ stdout: string }>;

/** Resolves and starts the launcher activity; throws with the device's reason. */
export async function launchApp(
  shell: ShellRunner,
  packageName: string,
  options: LaunchOptions = {},
): Promise<{ component: string }> {
  const name = assertPackageName(packageName);
  const resolved = await shell(launcherResolveCommand(name));
  const component = parseLauncherComponent(resolved.stdout, name);
  if (!component) throw new Error(`${name} 没有可启动的 Activity`);
  const started = await shell(amStartCommand(component, options));
  const failure = launchFailure(started.stdout);
  if (failure) throw new Error(`启动 ${name} 失败：${failure}`);
  return { component };
}
