/**
 * The commands group over the local adb server (01 §5.6): applications, shell,
 * URL, reboot, device facts, settings and store accounts. Every command and
 * every output classifier is the one the STF backend uses; only the transport
 * changed, from an STF `shell.command` transaction to `shell,v2,raw:` on 5038,
 * which runs as the shell user exactly like STF did.
 *
 * Values that reach a command line are validated before they are quoted: the
 * contract regex already bounds package and component names, and they are
 * checked again here because a quote is not a validator (05 §2).
 */

import { assertPackageName, shellQuote } from "@redroid/device-port";
import type { Phase4ClientMessage } from "@redroid/redroid-contract";

import { AdbExecutor, type ShellResult } from "./adb-exec.js";
import { openAdbService, type AdbServer } from "./adb-host.js";
import {
  ACK_DEFERRED,
  type AuditMetadata,
  type DeviceChannel,
  type GroupBackend,
} from "./device-backend.js";
import {
  appClearDataFailureReason,
  appLaunchFailureReason,
  androidFailureReason,
  DEVICE_FACT_PROBE,
  developerModeEnabled,
  deviceFactsFromProbe,
  parseResolvedLauncherActivity,
  parseThirdPartyPackages,
  settingsShortcutTargets,
  shellComponentArgument,
  STF_AGENT_PACKAGE,
} from "./device-shared.js";
import { NativeApkInstaller } from "./native-apk.js";
import { NativeFiles } from "./native-files.js";
import { NativeForwards } from "./native-forwards.js";
import { NativeLogcat } from "./native-logcat.js";
import type { Phase4UploadRegistry } from "./phase4-upload.js";
import type { Phase5ContentRegistry } from "./phase5-content.js";
import { PtyShells } from "./pty-shells.js";

const commandError = (code: string, message: string, reason?: string) =>
  Object.assign(new Error(message), {
    code,
    ...(reason ? { reason } : {}),
  });

/** `Account {name=…, type=com.google}` lines in `dumpsys account`. */
export const parseGoogleAccounts = (output: string): string[] => {
  const accounts: string[] = [];
  for (const match of output.matchAll(
    /Account \{name=([^,{}\n]+), type=com\.google\}/g,
  )) {
    const name = match[1]?.trim();
    if (name && !accounts.includes(name)) accounts.push(name);
    if (accounts.length >= 100) break;
  }
  return accounts;
};

/** `user_rotation` 0–3 → degrees; anything else is unknown. */
export const rotationDegrees = (value: string): 0 | 90 | 180 | 270 | null => {
  const index = Number(value.trim());
  return index === 0 || index === 1 || index === 2 || index === 3
    ? ([0, 90, 180, 270] as const)[index]
    : null;
};

/** The STF shell transaction merged stderr into stdout; classifiers expect that. */
const combined = (result: ShellResult) =>
  result.stdout.toString("utf8") + result.stderr.toString("utf8");

export interface NativeCommandsOptions {
  adb: AdbServer;
  uploadRegistry: Phase4UploadRegistry;
  contentRegistry: Phase5ContentRegistry;
  /** Injectable for tests; defaults to the real PTY over `adb`. */
  shells?: PtyShells;
  executor?: AdbExecutor;
}

export const createNativeCommandsBackend = (
  channel: DeviceChannel,
  options: NativeCommandsOptions,
): GroupBackend => {
  const grant = channel.grant;
  const serial = grant.serial;
  const adb = options.executor ?? new AdbExecutor(options.adb);
  const shells =
    options.shells ??
    new PtyShells({
      channel,
      adbHost: options.adb.host,
      adbPort: options.adb.port,
    });
  const logcat = new NativeLogcat(channel, adb, options.contentRegistry);
  const apk = new NativeApkInstaller(
    channel,
    adb,
    options.adb,
    options.uploadRegistry,
  );
  const forwards = new NativeForwards(channel, options.adb);
  const files = new NativeFiles(
    channel,
    adb,
    options.adb,
    options.contentRegistry,
  );
  const audit = (action: string, metadata?: AuditMetadata) =>
    channel.audit(action, metadata);
  const shell = async (command: string, timeoutMs = 30_000) =>
    combined(
      await adb.runShell(serial, command, {
        timeoutMs,
        maxBytes: 1024 * 1024,
        signal: channel.signal,
      }),
    );
  const launcherActivity = async (packageName: string) =>
    parseResolvedLauncherActivity(
      packageName,
      await shell(
        `cmd package resolve-activity --brief ${shellQuote(packageName)}`,
      ),
    );
  let closed = false;

  const handle = async (
    message: Phase4ClientMessage,
  ): Promise<Record<string, unknown> | typeof ACK_DEFERRED> => {
    switch (message.type) {
      case "apps.list": {
        const applications = new Map(
          options.uploadRegistry
            .installedApplications(grant)
            .map((application) => [application.packageName, application]),
        );
        for (const application of parseThirdPartyPackages(
          await shell("pm list packages -3", 30_000),
        ))
          if (!applications.has(application.packageName))
            applications.set(application.packageName, application);
        const inventory = [...applications.values()];
        const start = message.payload.cursor;
        const end = start + message.payload.limit;
        return {
          applications: inventory.slice(start, end),
          nextCursor: end < inventory.length ? end : null,
          total: inventory.length,
        };
      }
      case "app.launch": {
        const packageName = assertPackageName(message.payload.packageName);
        const activity =
          message.payload.activity ?? (await launcherActivity(packageName));
        // redroid has no physical keys, so plain `monkey -p` aborts on its
        // default 2% SYS_KEYS factor before injecting.
        const output = await shell(
          activity
            ? `am start -n ${shellComponentArgument(packageName, activity)}`
            : `monkey -p ${packageName} --pct-syskeys 0 1`,
        );
        const failure = appLaunchFailureReason(output);
        if (failure)
          throw commandError(
            "STF_COMMAND_FAILED",
            "app launch failed",
            failure,
          );
        await audit("stf.control.app-launch", {
          packageName,
          resolved: activity !== null,
        });
        return {};
      }
      case "settings.shortcut": {
        const { shortcut } = message.payload;
        const target = settingsShortcutTargets[shortcut];
        // Developer options resolve to a disabled placeholder until the
        // build number has been tapped, so send the operator to About phone.
        const blocked =
          "requiresDeveloperMode" in target &&
          target.requiresDeveloperMode &&
          !developerModeEnabled(
            await shell("settings get global development_settings_enabled"),
          );
        let argument: string;
        if (blocked) argument = "-a android.settings.DEVICE_INFO_SETTINGS";
        else if ("intent" in target && target.intent) argument = target.intent;
        else {
          const { packageName } = target as { packageName: string };
          const activity = await launcherActivity(packageName);
          if (!activity)
            throw commandError(
              "STF_COMMAND_FAILED",
              "shortcut missing",
              target.missing,
            );
          argument = `-n ${shellComponentArgument(packageName, activity)}`;
        }
        const failure = appLaunchFailureReason(
          await shell(`am start ${argument}`),
        );
        if (failure)
          throw commandError(
            "STF_COMMAND_FAILED",
            "shortcut failed",
            "missing" in target && target.missing ? target.missing : failure,
          );
        await audit("stf.control.settings-shortcut", { shortcut, blocked });
        return { shortcut, fallback: blocked ? "device-info" : null };
      }
      case "app.stop": {
        const packageName = assertPackageName(message.payload.packageName);
        await shell(`am force-stop ${packageName}`);
        await audit("stf.control.app-stop", { packageName });
        return {};
      }
      case "app.clear-data": {
        const packageName = assertPackageName(message.payload.packageName);
        // Kept from the STF backend: clearing its agent drops the channel.
        if (packageName === STF_AGENT_PACKAGE)
          throw commandError(
            "STF_COMMAND_FAILED",
            "protected package",
            "不能清除云手机服务组件的数据",
          );
        const failure = appClearDataFailureReason(
          await shell(`pm clear ${packageName}`),
        );
        if (failure)
          throw commandError(
            "STF_COMMAND_FAILED",
            "clear-data failed",
            failure,
          );
        await audit("stf.control.app-clear-data", { packageName });
        return {};
      }
      case "app.uninstall": {
        const packageName = assertPackageName(message.payload.packageName);
        const output = await shell(`pm uninstall ${packageName}`, 60_000);
        if (!/^\s*Success\s*$/m.test(output))
          throw commandError(
            "STF_COMMAND_FAILED",
            "uninstall failed",
            androidFailureReason(output) ?? "设备未确认卸载结果",
          );
        await audit("stf.control.app-uninstall", { packageName });
        options.uploadRegistry.markUninstalled(packageName, grant);
        return {};
      }
      case "shell.command": {
        // One command, one answer. stderr is folded into stdout by the shell
        // itself so the output keeps its interleaving, as STF returned it.
        const result = await adb.runShell(
          serial,
          `{ ${message.payload.command}\n} 2>&1`,
          {
            timeoutMs: message.payload.timeoutMs ?? 30_000,
            maxBytes: 32 * 1024,
            keep: "tail",
            signal: channel.signal,
          },
        );
        const output = result.stdout.toString("utf8");
        await audit("stf.control.shell-command", {
          bytes: result.stdout.length,
          truncated: result.truncated,
        });
        return {
          output,
          truncated: result.truncated,
          exitCode: result.exitCode,
        };
      }
      case "shell.open":
        return shells.open(message.payload.cols, message.payload.rows);
      case "shell.input":
        return shells.input(
          message.payload.shellSessionId,
          message.payload.data,
        );
      case "shell.resize":
        return shells.resize(
          message.payload.shellSessionId,
          message.payload.cols,
          message.payload.rows,
        );
      case "shell.close":
        await shells.close(message.payload.shellSessionId, "client");
        return {};
      case "logcat.start":
        return logcat.start(message.payload);
      case "logcat.stop":
        return logcat.stop();
      case "logcat.clear-view":
        return logcat.clearView();
      case "logcat.export":
        return logcat.export(message.payload);
      case "app.install":
        return apk.install(message);
      case "app.install.cancel":
        return apk.cancel(message);
      case "port-forward.list":
        return forwards.list();
      case "port-forward.create":
        return forwards.create(message.payload);
      case "port-forward.remove":
        return forwards.remove(message.payload);
      case "screenshot.capture":
        return files.captureScreenshot();
      case "screenshot.list":
        return files.screenshotList();
      case "screenshot.clear":
        return files.screenshotClear();
      case "file.list":
        return files.list(message.payload);
      case "file.download":
        return files.download(message.payload);
      case "url.open": {
        const { url, browser } = message.payload;
        let browserArgument = "";
        if (browser !== null) {
          try {
            browserArgument = ` -p ${assertPackageName(browser)}`;
          } catch {
            throw commandError(
              "STF_COMMAND_FAILED",
              "browser rejected",
              "浏览器包名不合法",
            );
          }
        }
        const failure = appLaunchFailureReason(
          await shell(
            `am start -a android.intent.action.VIEW -d ${shellQuote(url)}${browserArgument}`,
          ),
        );
        if (failure)
          throw commandError("STF_COMMAND_FAILED", "url open failed", failure);
        await audit("stf.control.url-open", {
          scheme: new URL(url).protocol.slice(0, -1),
        });
        return {};
      }
      case "device.reboot": {
        await audit("stf.control.android-reboot", { phase: "accepted" });
        // `reboot:` answers OKAY and then the device goes away; the socket
        // is not waited on.
        const { socket } = await openAdbService({
          host: options.adb.host,
          port: options.adb.port,
          serial,
          service: "reboot:",
        });
        socket.destroy();
        return { kind: "android-device-reboot", phase: "accepted" };
      }
      case "device.power-off": {
        // redroid has no firmware power button: halting init stops the
        // container, so the instance can only come back from the pool.
        const output = await shell("reboot -p", 15_000).catch(() => "");
        await audit("stf.control.android-power-off", { phase: "accepted" });
        return {
          kind: "android-device-power-off",
          phase: "accepted",
          reported: output.slice(0, 200),
        };
      }
      case "device-settings.get":
      case "device-settings.set":
        // ADR-021 §五: ringer, Wi-Fi and Bluetooth need a device-side helper
        // the native backend does not install.
        throw commandError(
          "CAPABILITY_UNSUPPORTED",
          "device settings unsupported",
          "该设备不支持此设置",
        );
      case "device-info.get": {
        const output = await shell(
          `${DEVICE_FACT_PROBE}; echo "userRotation=$(settings get system user_rotation 2>/dev/null)"`,
          20_000,
        ).catch(() => "");
        const probed = deviceFactsFromProbe(output);
        const size = /^wmSize=.*?(\d+)x(\d+)/m.exec(output);
        const rotation = rotationDegrees(
          /^userRotation=(.*)$/m.exec(output)?.[1] ?? "",
        );
        const fact = (value: string | number | boolean | null) =>
          value === null
            ? { state: "unknown" as const, value: null }
            : { state: "supported" as const, value };
        const absent = { state: "not-applicable" as const, value: null };
        channel.emit("device-info", {
          state: "supported",
          observedAt: new Date().toISOString(),
          fields: {
            serial: fact(serial),
            displayWidth: fact(size ? Number(size[1]) : null),
            displayHeight: fact(size ? Number(size[2]) : null),
            rotation: fact(rotation),
            displayDensity: fact(probed.displayDensity),
            displayFps: fact(probed.displayFps),
            displayInches: fact(probed.displayInches),
            displaySecure: fact(null),
            displayXdpi: fact(probed.displayXdpi),
            displayYdpi: fact(probed.displayYdpi),
            platform: fact(probed.platform),
            version: fact(probed.version),
            sdk: fact(probed.sdk),
            abi: fact(probed.abi),
            manufacturer: fact(probed.manufacturer),
            model: fact(probed.model),
            cpuName: fact(probed.cpuName),
            cpuCores: fact(probed.cpuCores),
            cpuFrequency: fact(probed.cpuFrequency),
            ramMb: fact(probed.ramMb),
            romMb: fact(probed.romMb),
            networkConnected: fact(probed.networkConnected),
            networkType: fact(probed.networkType),
            networkSubtype: absent,
            networkFailover: absent,
            networkRoaming: absent,
            airplaneMode: fact(probed.airplaneMode),
            physicalDevice: absent,
            battery: absent,
            sim: absent,
          },
        });
        return { reprobing: message.payload.reprobe };
      }
      case "store-account.list":
        return {
          accounts: parseGoogleAccounts(await shell("dumpsys account")),
        };
      case "store-account.remove":
        throw commandError(
          "CAPABILITY_UNSUPPORTED",
          "account removal unsupported",
          "该设备不支持移除账号",
        );
      case "store-account.add":
        throw commandError(
          "VAULT_UNAVAILABLE",
          "qualified secret vault unavailable",
        );
      default:
        throw commandError(
          "PROTOCOL_MESSAGE_UNSUPPORTED",
          `${message.type} is not a commands-group message`,
        );
    }
  };

  return {
    handle,
    async close() {
      if (closed) return;
      closed = true;
      logcat.close();
      apk.close();
      await Promise.all([
        forwards.closeAll(),
        shells.closeAll("session-closed"),
      ]);
    },
  };
};
