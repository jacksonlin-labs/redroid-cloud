/**
 * Device-side helpers shared by the backends: Android output classification,
 * the interactive-shell profile, the device fact probe, logcat priorities and
 * stable error mapping. Nothing here talks to a socket (moved out of
 * phase4-gateway.ts in SR-T2; the STF-only transaction helpers went with the
 * STF backend in SR-T37).
 */

import { phase4StableErrorSchema } from "@redroid/redroid-contract";
import {
  developerModeEnabled,
  settingsShortcutTargets,
} from "@redroid/redroid-contract";

/**
 * Android ships no shell profile, so nothing switches colour on even though a
 * PTY hands every tool a real tty to detect. This is that profile.
 *
 * The prompt is deliberately left alone: colouring PS1 without non-printing
 * delimiters makes mksh miscount its width and put the caret in the wrong place
 * on long lines, which is a worse regression than a monochrome prompt.
 */
export const SHELL_INIT_MARKER = "__REDROID_SHELL_READY_42__";

/**
 * `$((21 * 2))` rather than a literal 42: a PTY echoes the line back, so a
 * marker written literally would be "seen" before the command had run.
 */
export const shellInitCommand = () =>
  [
    "alias ls='ls --color=auto' 2>/dev/null",
    "alias grep='grep --color=auto' 2>/dev/null",
    "alias egrep='egrep --color=auto' 2>/dev/null",
    "alias fgrep='fgrep --color=auto' 2>/dev/null",
    "printf '__REDROID_SHELL_READY_%s__' $((21 * 2))",
  ].join("; ") + "\n";

/** Output withheld while the profile is applied, so its echo never shows. */
const SHELL_INIT_GATE_LIMIT = 8_192;

/**
 * Holds device output back until the init marker arrives, then releases
 * everything after it. A device that never answers must not be able to withhold
 * output forever, so the gate also opens on size.
 */
export const shellInitGate = (
  buffered: string,
  chunk: string,
  limit = SHELL_INIT_GATE_LIMIT,
): { open: boolean; forward: string; buffered: string } => {
  const combined = `${buffered}${chunk}`;
  const at = combined.indexOf(SHELL_INIT_MARKER);
  if (at >= 0)
    return {
      open: true,
      forward: combined.slice(at + SHELL_INIT_MARKER.length),
      buffered: "",
    };
  if (combined.length > limit)
    return { open: true, forward: combined, buffered: "" };
  return { open: false, forward: "", buffered: combined };
};

/** Flattens command output (string, Buffer, nested `data`) into text. */
export const transactionText = (value: unknown, depth = 0): string => {
  if (depth > 4 || value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8");
  if (Array.isArray(value))
    return value.map((item) => transactionText(item, depth + 1)).join("");
  if (typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  if (
    record.type === "Buffer" &&
    Array.isArray(record.data) &&
    record.data.every(
      (item) =>
        Number.isInteger(item) && Number(item) >= 0 && Number(item) <= 255,
    )
  )
    return Buffer.from(record.data as number[]).toString("utf8");
  return transactionText(
    record.lastData ?? record.data ?? record.body,
    depth + 1,
  );
};

export const STF_AGENT_PACKAGE = "jp.co.cyberagent.stf";

export const parseThirdPartyPackages = (output: string) =>
  [
    ...new Set(
      output.split(/\r?\n/).flatMap((line) => {
        const packageName = line.startsWith("package:")
          ? line.slice("package:".length).trim()
          : "";
        return /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(
          packageName,
        ) && packageName !== STF_AGENT_PACKAGE
          ? [packageName]
          : [];
      }),
    ),
  ]
    .sort()
    .map((packageName) => ({
      packageName,
      name: packageName,
      system: false as const,
      activities: [] as string[],
    }));

const androidComponentName = /^[A-Za-z0-9_.$]+$/;

/**
 * Settings components differ per Android release (`.Settings` on 8.1 vs
 * `.homepage.SettingsHomepageActivity` on 14), so a shortcut with a standard
 * intent action lets the device resolve itself. The browser and file manager
 * have no such action on these AOSP images, so those resolve by package
 * through the same launcher lookup `app.launch` uses.
 */
// Moved to @redroid/redroid-contract so recorded scripts replay a shortcut exactly
// the way this button runs it (T16-fix-3).
export { developerModeEnabled, settingsShortcutTargets };

/**
 * Activity names legitimately contain `$` (`.Settings$WifiSettingsActivity`),
 * which the STF shell would otherwise expand away. The frozen contract regex
 * admits no single quote, so single quoting is total.
 */
export const shellComponentArgument = (packageName: string, activity: string) =>
  `'${packageName}/${activity}'`;

/**
 * `pm list packages -3` carries no activity, so a launch has to resolve the
 * launcher component itself. Only a component that still matches the frozen
 * contract regex may be interpolated into the shell command.
 */
export const parseResolvedLauncherActivity = (
  packageName: string,
  output: string,
): string | null => {
  const prefix = `${packageName}/`;
  for (const line of output.split(/\r?\n/)) {
    const value = line.trim();
    if (!value.startsWith(prefix)) continue;
    const activity = value.slice(prefix.length);
    if (androidComponentName.test(activity)) return activity;
  }
  return null;
};

/**
 * `am start` and `monkey` report failures on stdout and still exit 0 through
 * the STF shell transaction, so the launch has to be classified here instead
 * of being acked blindly.
 */
export const appLaunchFailureReason = (output: string): string | null => {
  if (/^\s*Error(?: type \d+)?\b/m.test(output))
    return "设备拒绝启动该应用，可能是启动组件不存在或被停用";
  if (/\bSecurityException\b/.test(output))
    return "设备拒绝启动该应用：启动组件未导出";
  if (/\bEvents injected:\s*[1-9]/.test(output)) return null;
  if (/^\s*(?:Starting|Warning: Activity not started)/m.test(output))
    return null;
  return "设备未确认启动结果，请稍后在屏幕上确认应用状态";
};

/**
 * `pm clear` exits 0 whether or not it cleared anything; only its output says.
 * reDroid 13 and 14 print "Failed" for a package that is not installed.
 */
export const appClearDataFailureReason = (output: string): string | null => {
  if (/^\s*Success\s*$/m.test(output)) return null;
  if (/\bSecurityException\b/.test(output)) return "设备拒绝清除该应用的数据";
  if (/Unknown package|not found|^\s*Failed/im.test(output))
    return "设备上没有这个应用";
  return "设备未确认清除结果";
};

const androidPackageManagerFailure = /\b(?:INSTALL|DELETE)_[A-Z0-9_]+\b/;

const androidFailureHints: Record<string, string> = {
  INSTALL_FAILED_NO_MATCHING_ABIS: "APK 的原生库与设备 ABI 不匹配",
  INSTALL_FAILED_OLDER_SDK: "APK 要求的 Android 版本高于该设备",
  INSTALL_FAILED_INSUFFICIENT_STORAGE: "设备存储空间不足",
  INSTALL_FAILED_ALREADY_EXISTS: "设备上已存在同包名应用",
  INSTALL_FAILED_UPDATE_INCOMPATIBLE: "与已安装版本的签名不兼容",
  INSTALL_FAILED_VERSION_DOWNGRADE: "APK 版本低于设备上已安装的版本",
  INSTALL_FAILED_INVALID_APK: "APK 文件无效或已损坏",
  INSTALL_FAILED_TEST_ONLY: "APK 被标记为 test-only，无法直接安装",
  INSTALL_PARSE_FAILED_NO_CERTIFICATES: "APK 未签名",
  DELETE_FAILED_INTERNAL_ERROR: "设备卸载该应用失败",
  DELETE_FAILED_DEVICE_POLICY_MANAGER: "设备策略禁止卸载该应用",
};

/**
 * Only the uppercase Android package-manager token leaves the device; the
 * surrounding transaction text may contain remote content and is dropped.
 */
export const androidFailureReason = (value: unknown): string | null => {
  const token = androidPackageManagerFailure.exec(transactionText(value))?.[0];
  if (!token) return null;
  const hint = androidFailureHints[token];
  return hint ? `${token}：${hint}` : token;
};

/**
 * STF fills a device's CPU, memory and display facts from a static database
 * keyed by market name, and a redroid container is in no such database — so
 * those fields arrive null no matter how healthy the device is. One shell
 * round trip reads them off the device itself instead.
 */
export const DEVICE_FACT_PROBE = [
  'echo "version=$(getprop ro.build.version.release)"',
  'echo "sdk=$(getprop ro.build.version.sdk)"',
  'echo "abi=$(getprop ro.product.cpu.abi)"',
  'echo "manufacturer=$(getprop ro.product.manufacturer)"',
  'echo "model=$(getprop ro.product.model)"',
  'echo "serial=$(getprop ro.serialno)"',
  'echo "cpuCores=$(grep -c ^processor /proc/cpuinfo)"',
  `echo "cpuName=$(grep -m 1 'model name' /proc/cpuinfo | cut -d: -f2)"`,
  `echo "cpuMhz=$(grep -m 1 'cpu MHz' /proc/cpuinfo | cut -d: -f2)"`,
  'echo "cpuMaxKhz=$(cat /sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq 2>/dev/null)"',
  'echo "cpuQuota=$(cat /sys/fs/cgroup/cpu.max 2>/dev/null)"',
  `echo "memTotalKb=$(grep -m 1 MemTotal /proc/meminfo | tr -cd '0-9')"`,
  'echo "memMaxBytes=$(cat /sys/fs/cgroup/memory.max 2>/dev/null)"',
  'echo "dataFs=$(df /data 2>/dev/null | tail -n 1)"',
  'echo "airplaneMode=$(settings get global airplane_mode_on 2>/dev/null)"',
  'echo "wmSize=$(wm size 2>/dev/null | tail -n 1)"',
  'echo "wmDensity=$(wm density 2>/dev/null | tail -n 1)"',
  `echo "displayFps=$(dumpsys display 2>/dev/null | grep -o 'fps=[0-9.]*' | head -n 1 | cut -d= -f2)"`,
  `echo "defaultIface=$(grep -m 1 -E '^[^[:space:]]+[[:space:]]+00000000[[:space:]]' /proc/net/route 2>/dev/null | cut -f 1)"`,
].join("; ");

/** Reads one `key=value` line per probe, keeping the first `=` as the split. */
const probeLines = (output: string) => {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const split = line.indexOf("=");
    if (split <= 0) continue;
    const key = line.slice(0, split).trim();
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key) || values.has(key)) continue;
    values.set(key, line.slice(split + 1).trim());
  }
  return values;
};

const probeText = (value: string | undefined) => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" || trimmed === "null" || trimmed === "unknown"
    ? null
    : trimmed;
};

const probeNumber = (value: string | undefined) => {
  const text = probeText(value);
  if (text === null) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
};

/** cgroup v2 writes "<quota> <period>", or "max <period>" when uncapped. */
const cgroupCpuCores = (value: string | undefined) => {
  const parts = probeText(value)?.split(/\s+/) ?? [];
  const quota = Number(parts[0]);
  const period = Number(parts[1]);
  if (!Number.isFinite(quota) || !Number.isFinite(period) || period <= 0)
    return null;
  const cores = quota / period;
  return cores > 0 ? Math.max(1, Math.round(cores)) : null;
};

/**
 * Turns the raw probe output into the same field vocabulary the device-info
 * event speaks, so the handler only has to prefer STF's value when it has one.
 */
export const deviceFactsFromProbe = (output: string) => {
  const raw = probeLines(output);
  const density = probeNumber(
    probeText(raw.get("wmDensity"))?.split(":").at(-1) ?? undefined,
  );
  const size = /(\d+)x(\d+)/.exec(raw.get("wmSize") ?? "");
  const width = size ? Number(size[1]) : null;
  const height = size ? Number(size[2]) : null;
  const inches =
    density && width && height
      ? Math.round((Math.hypot(width, height) / density) * 10) / 10
      : null;
  // A container sees the host's core count and RAM unless a cgroup caps it,
  // so the cgroup limit wins whenever it is the smaller, real number.
  const hostCores = probeNumber(raw.get("cpuCores"));
  const quotaCores = cgroupCpuCores(raw.get("cpuQuota"));
  const memTotalKb = probeNumber(raw.get("memTotalKb"));
  const memMaxBytes = probeNumber(raw.get("memMaxBytes"));
  const ramBytes =
    memMaxBytes !== null && memTotalKb !== null
      ? Math.min(memMaxBytes, memTotalKb * 1024)
      : (memMaxBytes ?? (memTotalKb === null ? null : memTotalKb * 1024));
  const dataBlocksKb = probeNumber(
    probeText(raw.get("dataFs"))?.split(/\s+/).at(1) ?? undefined,
  );
  const maxKhz = probeNumber(raw.get("cpuMaxKhz"));
  const cpuMhz = probeNumber(probeText(raw.get("cpuMhz")) ?? undefined);
  const iface = probeText(raw.get("defaultIface"));
  const airplane = probeNumber(raw.get("airplaneMode"));
  return {
    platform: "Android",
    version: probeText(raw.get("version")),
    sdk: probeNumber(raw.get("sdk")),
    abi: probeText(raw.get("abi")),
    manufacturer: probeText(raw.get("manufacturer")),
    model: probeText(raw.get("model")),
    serial: probeText(raw.get("serial")),
    cpuName: probeText(raw.get("cpuName")),
    cpuCores: quotaCores ?? hostCores,
    cpuFrequency: maxKhz
      ? Math.round(maxKhz / 1000)
      : cpuMhz
        ? Math.round(cpuMhz)
        : null,
    ramMb: ramBytes === null ? null : Math.round(ramBytes / (1024 * 1024)),
    romMb: dataBlocksKb === null ? null : Math.round(dataBlocksKb / 1024),
    displayDensity: density,
    displayInches: inches,
    // A virtual display has no glass: its physical dpi is the density it was
    // configured with, which is what Android reports for it too.
    displayXdpi: density,
    displayYdpi: density,
    displayFps: probeNumber(raw.get("displayFps")),
    networkConnected: iface === null ? null : true,
    networkType: iface?.startsWith("wlan") ? "WIFI" : iface ? "ETHERNET" : null,
    airplaneMode: airplane === null ? null : airplane === 1,
  } satisfies Record<string, string | number | boolean | null>;
};

const androidLogPriorities = {
  verbose: 2,
  debug: 3,
  info: 4,
  warn: 5,
  error: 6,
  fatal: 7,
} as const;

export const androidLogPriority = (
  level: keyof typeof androidLogPriorities,
): number => androidLogPriorities[level];

/** ADB failures keep their own stable codes so they stay separable from STF. */
export const adbStableError = (code: string) =>
  code === "ADB_UNAVAILABLE" ||
  code === "ADB_TARGET_REJECTED" ||
  code === "ADB_PROTOCOL_ERROR"
    ? code
    : "STF_COMMAND_FAILED";

export const phase4ErrorCode = (
  error: unknown,
  fallback:
    "CONTROL_TICKET_INVALID" | "STF_COMMAND_FAILED" | "STF_WORKER_UNAVAILABLE",
) => {
  const candidate = (error as { code?: unknown })?.code;
  if (
    candidate === "ADB_UNAVAILABLE" ||
    candidate === "ADB_TARGET_REJECTED" ||
    candidate === "ADB_PROTOCOL_ERROR"
  )
    return candidate;
  if (candidate === "STF_OWNER_MISMATCH") return "OWNER_MISMATCH";
  if (
    candidate === "STF_UNAVAILABLE" ||
    candidate === "EXTERNAL_STATE_UNKNOWN" ||
    candidate === "STF_DEVICE_NOT_PRESENT" ||
    candidate === "STF_DEVICE_NOT_READY"
  )
    return "STF_WORKER_UNAVAILABLE";
  const parsed = phase4StableErrorSchema.safeParse(candidate);
  return parsed.success ? parsed.data : fallback;
};

/**
 * The stable code alone cannot tell an operator why a command failed, so a
 * bounded reason is forwarded to the session owner. Only reasons this bridge
 * authored, or an Android package-manager token, are allowed through — raw
 * transaction text may contain remote content.
 */
export const phase4ErrorReason = (error: unknown): string => {
  const reason = (error as { reason?: unknown })?.reason;
  if (typeof reason === "string" && reason.length > 0)
    return reason.slice(0, 256);
  const android = androidFailureReason((error as { detail?: unknown })?.detail);
  return android ? android.slice(0, 256) : "远程命令执行失败";
};
