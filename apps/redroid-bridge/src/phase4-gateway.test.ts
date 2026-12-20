import { describe, expect, it } from "vitest";

import {
  adbStableError,
  DEVICE_FACT_PROBE,
  deviceFactsFromProbe,
  SHELL_INIT_MARKER,
  shellInitCommand,
  shellInitGate,
  androidFailureReason,
  androidLogPriority,
  appClearDataFailureReason,
  appLaunchFailureReason,
  capabilityFor,
  parseResolvedLauncherActivity,
  phase4ErrorReason,
  developerModeEnabled,
  settingsShortcutTargets,
  shellComponentArgument,
  parseThirdPartyPackages,
  parsePhase4Upgrade,
  transactionText,
  shellInputBudget,
} from "./phase4-gateway.js";
import { phase4ClientMessageSchema } from "@redroid/redroid-contract";
import { browserSessionToken } from "./platform-client.js";

const sessionId = "11111111-1111-4111-8111-111111111111";
const request = (
  overrides: Partial<{
    url: string;
    origin: string;
    host: string;
    protocol: string;
  }> = {},
) => ({
  url: overrides.url ?? `/ws/v1/control/${sessionId}`,
  headers: {
    origin: overrides.origin ?? "https://192.168.10.144",
    host: overrides.host ?? "192.168.10.144",
    "sec-websocket-protocol":
      overrides.protocol ?? "redroid-control-v1, redroid-ticket.opaque-ticket",
  },
});

describe("command output text", () => {
  it("normalizes string arrays and Buffer JSON", () => {
    expect(transactionText({ data: ["alpha", "beta"] })).toBe("alphabeta");
    expect(
      transactionText({
        data: { type: "Buffer", data: [101, 120, 105, 116, 48] },
      }),
    ).toBe("exit0");
  });

  it("rejects unrelated and over-deep payloads", () => {
    expect(transactionText({ unrelated: "content" })).toBe("");
    expect(
      transactionText({
        data: { data: { data: { data: { data: "deep" } } } },
      }),
    ).toBe("");
  });
});

describe("Phase 4 live application inventory", () => {
  it("derives every real third-party package and excludes the STF helper", () => {
    expect(
      parseThirdPartyPackages(
        [
          "package:com.tencent.android.qqdownloader",
          "package:com.ss.android.ugc.aweme.lite",
          "package:jp.co.cyberagent.stf",
          "package:invalid package",
          "",
        ].join("\n"),
      ),
    ).toEqual([
      {
        packageName: "com.ss.android.ugc.aweme.lite",
        name: "com.ss.android.ugc.aweme.lite",
        system: false,
        activities: [],
      },
      {
        packageName: "com.tencent.android.qqdownloader",
        name: "com.tencent.android.qqdownloader",
        system: false,
        activities: [],
      },
    ]);
  });
});

describe("Phase 4 WebSocket handshake", () => {
  it("keeps the one-time ticket in the subprotocol and out of the URL", () => {
    const parsed = parsePhase4Upgrade(
      request(),
      ["https://192.168.10.144"],
      ["192.168.10.144"],
    );
    expect(parsed).toEqual({
      ok: true,
      controlSessionId: sessionId,
      ticket: "opaque-ticket",
      caller: "browser",
    });
    expect(request().url).not.toContain("ticket");
  });

  it("rejects untrusted origins, hosts and missing fixed protocol", () => {
    const allowedOrigins = ["https://192.168.10.144"];
    const allowedHosts = ["192.168.10.144"];
    expect(
      parsePhase4Upgrade(
        request({ origin: "https://attacker.invalid" }),
        allowedOrigins,
        allowedHosts,
      ),
    ).toMatchObject({ ok: false, code: "ORIGIN_NOT_ALLOWED" });
    expect(
      parsePhase4Upgrade(
        request({ host: "attacker.invalid" }),
        allowedOrigins,
        allowedHosts,
      ),
    ).toMatchObject({ ok: false, code: "ORIGIN_NOT_ALLOWED" });
    expect(
      parsePhase4Upgrade(
        request({ protocol: "redroid-ticket.opaque-ticket" }),
        allowedOrigins,
        allowedHosts,
      ),
    ).toMatchObject({ ok: false, code: "PROTOCOL_MESSAGE_UNSUPPORTED" });
  });

  it("rejects ticket query parameters and empty ticket subprotocols", () => {
    const allowedOrigins = ["https://192.168.10.144"];
    const allowedHosts = ["192.168.10.144"];
    expect(
      parsePhase4Upgrade(
        request({ url: `/ws/v1/control/${sessionId}?ticket=leak` }),
        allowedOrigins,
        allowedHosts,
      ),
    ).toMatchObject({ ok: false, code: "CONTROL_TICKET_INVALID" });
    expect(
      parsePhase4Upgrade(
        request({ protocol: "redroid-control-v1, redroid-ticket." }),
        allowedOrigins,
        allowedHosts,
      ),
    ).toMatchObject({ ok: false, code: "CONTROL_TICKET_INVALID" });
  });

  it("extracts only the HttpOnly Platform session cookie proof", () => {
    const token = "s".repeat(48);
    expect(
      browserSessionToken(`theme=dark; __Host-redroid_session=${token}`),
    ).toBe(token);
    expect(browserSessionToken("theme=dark")).toBeNull();
    expect(browserSessionToken("__Host-redroid_session=short")).toBeNull();
  });
});

describe("Phase 5 granular capability authorization", () => {
  const message = (type: string, payload: Record<string, unknown> = {}) =>
    ({
      version: 1,
      id: "11111111-1111-4111-8111-111111111111",
      sequence: 1,
      type,
      payload,
    }) as never;

  it("separates read, export, mutation, revoke and fail-closed Store grants", () => {
    expect(
      capabilityFor(message("logcat.start", { level: "info", filters: {} })),
    ).toBe("logcat");
    expect(capabilityFor(message("logcat.export", { format: "text" }))).toBe(
      "logcat.export",
    );
    expect(capabilityFor(message("screenshot.capture"))).toBe("screenshot");
    // shell.command is a one-shot rather than a terminal, but it grants nothing
    // shell.open does not - both land on the same capability, and a PTY can
    // already run anything a single command can.
    expect(capabilityFor(message("shell.command", { command: "id" }))).toBe(
      "shell",
    );
    expect(capabilityFor(message("shell.open", { cols: 80, rows: 24 }))).toBe(
      "shell",
    );
    expect(
      capabilityFor(message("file.list", { path: "/storage/emulated/0" })),
    ).toBe("files.list");
    expect(
      capabilityFor(
        message("file.download", { path: "/storage/emulated/0/a" }),
      ),
    ).toBe("files.download");
    expect(capabilityFor(message("remote-debug.close"))).toBe(
      "remote-debug.revoke",
    );
    expect(capabilityFor(message("port-forward.list"))).toBe(
      "port-forward.list",
    );
    expect(capabilityFor(message("port-forward.create"))).toBe("port-forward");
    expect(capabilityFor(message("store-account.list"))).toBe(
      "store-account.list",
    );
    expect(capabilityFor(message("store-account.remove"))).toBe(
      "store-account.remove",
    );
    expect(capabilityFor(message("store-account.add"))).toBe(
      "store-account.add",
    );
    expect(
      capabilityFor(
        message("device-settings.set", { setting: "ringer", value: "NORMAL" }),
      ),
    ).toBe("device-settings.ringer");
    expect(
      capabilityFor(
        message("device-settings.set", { setting: "wifi", value: true }),
      ),
    ).toBe("device-settings.wifi");
    expect(
      capabilityFor(
        message("device-settings.set", { setting: "bluetooth", value: true }),
      ),
    ).toBe("device-settings.bluetooth");
  });
});

describe("logcat priorities", () => {
  it("maps platform level names to Android log priorities", () => {
    expect([
      androidLogPriority("verbose"),
      androidLogPriority("debug"),
      androidLogPriority("info"),
      androidLogPriority("warn"),
      androidLogPriority("error"),
      androidLogPriority("fatal"),
    ]).toEqual([2, 3, 4, 5, 6, 7]);
  });
});

describe("Phase 4 app launch on redroid", () => {
  it("resolves the launcher component that `pm list packages -3` cannot supply", () => {
    expect(
      parseResolvedLauncherActivity(
        "xyz.chatboxapp.chatbox",
        [
          "priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false",
          "xyz.chatboxapp.chatbox/.MainActivity",
        ].join("\n"),
      ),
    ).toBe(".MainActivity");
    expect(
      parseResolvedLauncherActivity("com.example.app", "No activity found"),
    ).toBeNull();
  });

  it("rejects a resolved component that would escape the frozen contract regex", () => {
    expect(
      parseResolvedLauncherActivity(
        "com.example.app",
        "com.example.app/.Main;rm -rf /",
      ),
    ).toBeNull();
  });

  it("classifies launch output instead of acking a silent failure", () => {
    expect(
      appLaunchFailureReason("Starting: Intent { cmp=com.example.app/.Main }"),
    ).toBeNull();
    expect(
      appLaunchFailureReason(
        "Warning: Activity not started, its current task has been brought to the front",
      ),
    ).toBeNull();
    expect(appLaunchFailureReason("Events injected: 1")).toBeNull();
    expect(
      appLaunchFailureReason(
        "Error: Activity class {com.example.app/.Main} does not exist.",
      ),
    ).toMatch(/拒绝启动/);
    expect(
      appLaunchFailureReason(
        "** SYS_KEYS has no physical keys but with factor 2.0%.",
      ),
    ).toMatch(/未确认启动结果/);
  });
});

describe("Phase 4 app clear-data", () => {
  it("has its own capability instead of riding on stop or uninstall", () => {
    const message = {
      version: 1,
      id: "msg_clear0001",
      sequence: 1,
      type: "app.clear-data",
      payload: { packageName: "com.example.app" },
    } as const;
    expect(phase4ClientMessageSchema.parse(message).type).toBe(
      "app.clear-data",
    );
    expect(capabilityFor(message)).toBe("apps.clear-data");
  });

  it("rejects a package name that could reach the shell", () => {
    expect(() =>
      phase4ClientMessageSchema.parse({
        version: 1,
        id: "msg_clear0002",
        sequence: 1,
        type: "app.clear-data",
        payload: { packageName: "com.example.app;reboot" },
      }),
    ).toThrow();
  });

  it("acks only on pm's Success line, since pm clear always exits 0", () => {
    expect(appClearDataFailureReason("Success\n")).toBeNull();
    // Verbatim from reDroid 13 and 14 for a package that is not installed.
    expect(appClearDataFailureReason("Failed\n")).toBe("设备上没有这个应用");
    expect(
      appClearDataFailureReason(
        "Exception occurred while executing 'clear':\njava.lang.SecurityException: PID 1 does not have permission",
      ),
    ).toBe("设备拒绝清除该应用的数据");
    expect(appClearDataFailureReason("")).toBe("设备未确认清除结果");
  });
});

describe("Phase 4 command failure reason", () => {
  it("forwards only the Android package-manager token, never the surrounding output", () => {
    expect(
      androidFailureReason(
        'Tried to install package "com.example.app", got "INSTALL_FAILED_NO_MATCHING_ABIS: Failed to extract native libraries, res=-113"',
      ),
    ).toBe("INSTALL_FAILED_NO_MATCHING_ABIS：APK 的原生库与设备 ABI 不匹配");
    expect(androidFailureReason("INSTALL_FAILED_SOMETHING_NEW")).toBe(
      "INSTALL_FAILED_SOMETHING_NEW",
    );
    expect(
      androidFailureReason("/sdcard/secret-note.txt: no such file"),
    ).toBeNull();
  });

  it("prefers a bridge-authored reason and falls back to the generic message", () => {
    expect(
      phase4ErrorReason({
        code: "STF_COMMAND_FAILED",
        reason: "设备拒绝启动该应用",
      }),
    ).toBe("设备拒绝启动该应用");
    expect(
      phase4ErrorReason({
        code: "STF_COMMAND_FAILED",
        detail: 'got "INSTALL_FAILED_OLDER_SDK"',
      }),
    ).toBe("INSTALL_FAILED_OLDER_SDK：APK 要求的 Android 版本高于该设备");
    expect(phase4ErrorReason(new Error("boom"))).toBe("远程命令执行失败");
  });

  it("bounds the reason to the frozen 256-character contract limit", () => {
    expect(phase4ErrorReason({ reason: "长".repeat(400) }).length).toBe(256);
  });
});

describe("Phase 4 settings shortcuts", () => {
  it("resolves each shortcut on the device instead of pinning a component", () => {
    expect(Object.keys(settingsShortcutTargets).sort()).toEqual([
      "app-list",
      "app-store",
      "browser",
      "developer-options",
      "files",
      "permissions",
      "system-settings",
      "wifi",
    ]);
    for (const target of Object.values(settingsShortcutTargets)) {
      const intent = "intent" in target ? target.intent : null;
      const packageName = "packageName" in target ? target.packageName : null;
      expect(Boolean(intent) !== Boolean(packageName)).toBe(true);
      if (intent) expect(intent.startsWith("-a ")).toBe(true);
    }
  });

  it("treats an unwritten developer flag as disabled so the guard engages", () => {
    expect(developerModeEnabled("1")).toBe(true);
    expect(developerModeEnabled("0")).toBe(false);
    expect(developerModeEnabled("null")).toBe(false);
    expect(developerModeEnabled("")).toBe(false);
  });

  it("reuses the apps.launch capability so no new grant is introduced", () => {
    expect(
      capabilityFor({
        version: 1,
        id: "11111111-1111-4111-8111-111111111111",
        sequence: 1,
        type: "settings.shortcut",
        payload: { shortcut: "wifi" },
      } as never),
    ).toBe("apps.launch");
  });

  it("quotes a component so `$` in a Settings activity survives the shell", () => {
    expect(
      shellComponentArgument(
        "com.android.settings",
        ".Settings$WifiSettingsActivity",
      ),
    ).toBe("'com.android.settings/.Settings$WifiSettingsActivity'");
  });
});

describe("terminal input budget", () => {
  const BUCKET = 8 * 1024;

  it("lets a burst of typing through without touching the budget floor", () => {
    let tokens = BUCKET;
    let at = 0;
    for (let key = 0; key < 200; key += 1) {
      const budget = shellInputBudget(tokens, at, at + 30, 1);
      expect(budget.allowed).toBe(true);
      tokens = budget.tokens;
      at += 30;
    }
    // 30ms of refill buys ~61 bytes, far more than the byte a keystroke costs,
    // so the bucket stays pinned at its cap less the last charge.
    expect(tokens).toBe(BUCKET - 1);
  });

  it("passes a multi-kilobyte paste in one message", () => {
    expect(shellInputBudget(BUCKET, 0, 0, 4 * 1024).allowed).toBe(true);
  });

  it("refuses a flood once the bucket is drained", () => {
    const drained = shellInputBudget(BUCKET, 0, 0, BUCKET);
    expect(drained.allowed).toBe(true);
    expect(shellInputBudget(drained.tokens, 0, 0, 1).allowed).toBe(false);
  });

  it("refills at the sustained rate rather than instantly", () => {
    // One second of silence buys 2 KiB back, not the whole bucket.
    expect(shellInputBudget(0, 0, 1_000, 2 * 1024).allowed).toBe(true);
    expect(shellInputBudget(0, 0, 1_000, 2 * 1024 + 1).allowed).toBe(false);
  });

  it("never refills past the bucket size", () => {
    expect(shellInputBudget(BUCKET, 0, 3_600_000, 1).tokens).toBe(BUCKET - 1);
  });

  it("ignores a clock that steps backwards", () => {
    expect(shellInputBudget(10, 5_000, 0, 20).allowed).toBe(false);
  });
});

describe("ADB shell failure codes", () => {
  it("keeps adb failures separable from STF failures", () => {
    expect(adbStableError("ADB_UNAVAILABLE")).toBe("ADB_UNAVAILABLE");
    expect(adbStableError("ADB_TARGET_REJECTED")).toBe("ADB_TARGET_REJECTED");
    expect(adbStableError("ADB_PROTOCOL_ERROR")).toBe("ADB_PROTOCOL_ERROR");
  });

  it("collapses anything unrecognised onto a stable contract code", () => {
    expect(adbStableError("ECONNREFUSED")).toBe("STF_COMMAND_FAILED");
  });
});

describe("interactive shell colour profile", () => {
  it("turns on the colour that a real tty makes detectable", () => {
    const init = shellInitCommand();

    expect(init).toContain("ls --color=auto");
    expect(init).toContain("grep --color=auto");
    expect(init.endsWith("\n")).toBe(true);
  });

  it("leaves the prompt alone", () => {
    // Colouring PS1 without non-printing delimiters makes mksh miscount the
    // prompt width and misplace the caret on long lines.
    expect(shellInitCommand()).not.toContain("PS1");
  });

  it("computes the marker at run time so the PTY echo cannot fake it", () => {
    const init = shellInitCommand();

    expect(init).not.toContain(SHELL_INIT_MARKER);
    expect(init).toContain("$((21 * 2))");
  });

  it("withholds the profile's own echo and releases what follows", () => {
    const echo = `${shellInitCommand()}`;
    const held = shellInitGate("", echo);
    expect(held.open).toBe(false);
    expect(held.forward).toBe("");

    const released = shellInitGate(
      held.buffered,
      `${SHELL_INIT_MARKER}redroid:/ $ `,
    );
    expect(released.open).toBe(true);
    expect(released.forward).toBe("redroid:/ $ ");
  });

  it("reassembles a marker split across two reads", () => {
    const first = shellInitGate("", SHELL_INIT_MARKER.slice(0, 10));
    expect(first.open).toBe(false);

    const second = shellInitGate(first.buffered, SHELL_INIT_MARKER.slice(10));
    expect(second.open).toBe(true);
    expect(second.forward).toBe("");
  });

  it("opens on size so a silent device cannot withhold output forever", () => {
    const flood = shellInitGate("", "x".repeat(64), 32);

    expect(flood.open).toBe(true);
    expect(flood.forward).toBe("x".repeat(64));
  });
});

describe("device facts read off a redroid container", () => {
  const probe = [
    "version=13",
    "sdk=33",
    "abi=x86_64",
    "manufacturer=redroid",
    "model=redroid13_x86_64",
    "serial=10.0.0.4:5555",
    "cpuCores=32",
    "cpuName= AMD EPYC 7B13",
    "cpuMhz= 2445.406",
    "cpuMaxKhz=",
    "cpuQuota=400000 100000",
    "memTotalKb=131072000",
    "memMaxBytes=4294967296",
    "dataFs=/dev/sdb1      61608348  5242880  53000000   9% /data",
    "airplaneMode=0",
    "wmSize=Physical size: 720x1280",
    "wmDensity=Physical density: 320",
    "displayFps=60.000",
    "defaultIface=eth0",
  ].join("\n");

  it("prefers the container's cgroup limits over the host's totals", () => {
    const facts = deviceFactsFromProbe(probe);
    expect(facts.cpuCores).toBe(4);
    expect(facts.ramMb).toBe(4096);
    expect(facts.romMb).toBe(60164);
  });

  it("reads the facts STF's device database has no entry for", () => {
    const facts = deviceFactsFromProbe(probe);
    expect(facts.platform).toBe("Android");
    expect(facts.version).toBe("13");
    expect(facts.sdk).toBe(33);
    expect(facts.abi).toBe("x86_64");
    expect(facts.cpuName).toBe("AMD EPYC 7B13");
    expect(facts.cpuFrequency).toBe(2445);
    expect(facts.displayDensity).toBe(320);
    expect(facts.displayXdpi).toBe(320);
    expect(facts.displayFps).toBe(60);
    // 720x1280 at 320dpi is a 4.6" panel, the same arithmetic STF uses.
    expect(facts.displayInches).toBe(4.6);
    expect(facts.networkConnected).toBe(true);
    expect(facts.networkType).toBe("ETHERNET");
    expect(facts.airplaneMode).toBe(false);
  });

  it("prefers the kernel's max frequency when the container exposes one", () => {
    const facts = deviceFactsFromProbe(
      probe.replace("cpuMaxKhz=", "cpuMaxKhz=3500000"),
    );
    expect(facts.cpuFrequency).toBe(3500);
  });

  it("reports a missing reading as null rather than guessing", () => {
    const facts = deviceFactsFromProbe(
      [
        "version=",
        "sdk=null",
        "cpuQuota=max 100000",
        "memMaxBytes=max",
        "airplaneMode=null",
        "defaultIface=",
      ].join("\n"),
    );
    expect(facts.version).toBeNull();
    expect(facts.sdk).toBeNull();
    expect(facts.cpuCores).toBeNull();
    expect(facts.ramMb).toBeNull();
    expect(facts.airplaneMode).toBeNull();
    expect(facts.networkConnected).toBeNull();
    expect(facts.networkType).toBeNull();
  });

  it("survives a device that answers nothing at all", () => {
    const facts = deviceFactsFromProbe("");
    expect(facts.model).toBeNull();
    expect(facts.displayInches).toBeNull();
    // The one fact that never needs asking.
    expect(facts.platform).toBe("Android");
  });

  it("asks for every field the merge can fall back on in one round trip", () => {
    expect(DEVICE_FACT_PROBE.split("; ").length).toBe(19);
    expect(DEVICE_FACT_PROBE).not.toContain("\n");
  });
});

describe("the service door into the control channel", () => {
  const KEY = "s".repeat(48);
  const serviceRequest = (
    overrides: Partial<{ key: string; origin: string; host: string }> = {},
  ) => ({
    url: `/ws/v1/control/${sessionId}`,
    headers: {
      // A server has no Origin and no Host worth checking, and it sends
      // neither. That is the point of the second door.
      ...(overrides.origin !== undefined ? { origin: overrides.origin } : {}),
      ...(overrides.host !== undefined ? { host: overrides.host } : {}),
      "x-redroid-bridge-key": overrides.key ?? KEY,
      "sec-websocket-protocol":
        "redroid-control-v1, redroid-ticket.opaque-ticket",
    },
  });

  it("lets the platform in without an Origin or a Host", () => {
    const parsed = parsePhase4Upgrade(serviceRequest(), [], [], KEY);
    expect(parsed).toMatchObject({
      ok: true,
      caller: "service",
      controlSessionId: sessionId,
      ticket: "opaque-ticket",
    });
  });

  // A wrong key is not a browser falling back. Something presented a credential
  // and got it wrong, and letting it through the browser door would hide that.
  it("refuses a wrong key instead of trying the browser door", () => {
    expect(
      parsePhase4Upgrade(
        serviceRequest({ key: "w".repeat(48) }),
        ["https://192.168.10.144"],
        ["192.168.10.144"],
        KEY,
      ),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses a key of the wrong length without comparing content", () => {
    expect(
      parsePhase4Upgrade(serviceRequest({ key: "s" }), [], [], KEY),
    ).toMatchObject({ ok: false, status: 403 });
  });

  // A deployment that configures no service key has only the browser door,
  // which is what every deployment had before this existed.
  it("has no service door when no key is configured", () => {
    expect(parsePhase4Upgrade(serviceRequest(), [], [])).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("refuses a short configured key rather than trusting it", () => {
    expect(
      parsePhase4Upgrade(serviceRequest({ key: "short" }), [], [], "short"),
    ).toMatchObject({ ok: false, status: 403 });
  });

  // The browser door must behave exactly as it did.
  it("leaves the browser path untouched", () => {
    expect(
      parsePhase4Upgrade(
        request(),
        ["https://192.168.10.144"],
        ["192.168.10.144"],
        KEY,
      ),
    ).toMatchObject({ ok: true, caller: "browser" });
    expect(
      parsePhase4Upgrade(
        request({ origin: "https://evil.example" }),
        ["https://192.168.10.144"],
        ["192.168.10.144"],
        KEY,
      ),
    ).toMatchObject({ ok: false, code: "ORIGIN_NOT_ALLOWED" });
  });

  // The door decides who may ask, never what they may do: the ticket still has
  // to be there, and it is still what carries the capabilities.
  it("still requires a ticket", () => {
    const parsed = parsePhase4Upgrade(
      {
        url: `/ws/v1/control/${sessionId}`,
        headers: {
          "x-redroid-bridge-key": KEY,
          "sec-websocket-protocol": "redroid-control-v1",
        },
      },
      [],
      [],
      KEY,
    );
    expect(parsed).toMatchObject({ ok: false, code: "CONTROL_TICKET_INVALID" });
  });
});
