import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import {
  phase4ClientMessageSchema,
  phase4ServerMessageSchema,
  type Phase4ClientMessage,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import type { AuditMetadata, DeviceChannel } from "./device-backend.js";
import {
  createNativeCommandsBackend,
  parseGoogleAccounts,
  rotationDegrees,
} from "./native-commands.js";
import { Phase4UploadRegistry } from "./phase4-upload.js";
import { Phase5ContentRegistry } from "./phase5-content.js";
import {
  shellFrame,
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

const SERIAL = "127.0.0.1:56000";
const grant: Phase4TicketGrant = {
  protocol: "redroid-control-v1",
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "ins-1",
  serial: SERIAL,
  capabilities: ["shell"],
  expiresAt: "2030-01-01T00:00:00.000Z",
  correlationId: "corr-1",
};

type Reply = { stdout?: string; stderr?: string; exit?: number };
let server: FakeAdbServer | null = null;
let transferDir = "";
afterEach(async () => {
  await server?.close();
  server = null;
  if (transferDir) rmSync(transferDir, { recursive: true, force: true });
  transferDir = "";
});

/**
 * A fake 5038 answering `shell,v2,raw:<cmd>` from `answer(cmd)` with real
 * shell v2 frames, and recording every service the backend opened.
 */
const setup = async (answer: (command: string) => Reply) => {
  const services: string[] = [];
  server = await startFakeAdbServer((service, connection) => {
    services.push(service);
    if (service.endsWith(":features"))
      connection.reply("shell_v2,cmd,stat_v2,ls_v2");
    else if (service.startsWith("host:transport:")) connection.okay();
    else if (service.startsWith("shell,v2,raw:")) {
      const reply = answer(service.slice("shell,v2,raw:".length));
      connection.socket.end(
        Buffer.concat([
          Buffer.from("OKAY"),
          ...(reply.stdout ? [shellFrame(1, reply.stdout)] : []),
          ...(reply.stderr ? [shellFrame(2, reply.stderr)] : []),
          shellFrame(3, Buffer.from([reply.exit ?? 0])),
        ]),
      );
    } else if (service === "reboot:") connection.okay();
    else connection.fail(`unexpected service ${service}`);
  });
  const events: Array<{ type: string; payload: unknown }> = [];
  const audits: Array<{ action: string; metadata?: AuditMetadata }> = [];
  // A plain async function, not vi.fn: tinyspy would mark rejections handled.
  const audit = async (action: string, metadata?: AuditMetadata) => {
    audits.push({ action, ...(metadata ? { metadata } : {}) });
  };
  const channel: DeviceChannel = {
    grant,
    emit: (type, payload) => {
      phase4ServerMessageSchema.parse({ version: 1, type, payload });
      events.push({ type, payload });
    },
    sendBinary: () => true,
    bufferedAmount: () => 0,
    audit,
    metrics: () => undefined,
    signal: new AbortController().signal,
    reply: () => undefined,
    fail: () => undefined,
    close: () => undefined,
  };
  transferDir = mkdtempSync(path.join(tmpdir(), "sr-t8-"));
  const backend = createNativeCommandsBackend(channel, {
    adb: { host: "127.0.0.1", port: server.port },
    uploadRegistry: new Phase4UploadRegistry(transferDir),
    contentRegistry: new Phase5ContentRegistry(
      path.join(transferDir, "content"),
    ),
  });
  let sequence = 0;
  // The native commands backend never defers an ack.
  const send = async (type: string, payload: Record<string, unknown> = {}) =>
    (await backend.handle(
      phase4ClientMessageSchema.parse({
        version: 1,
        id: `msg_${String(++sequence).padStart(8, "0")}`,
        sequence,
        type,
        payload,
      }) as Phase4ClientMessage,
    )) as Record<string, unknown>;
  const commands = () =>
    services
      .filter((service) => service.startsWith("shell,v2,raw:"))
      .map((service) => service.slice("shell,v2,raw:".length));
  return { backend, send, events, audits, services, commands };
};

describe("applications", () => {
  it("lists third-party packages without the STF agent, paged", async () => {
    const { send, commands } = await setup(() => ({
      stdout:
        "package:com.example.alpha\npackage:jp.co.cyberagent.stf\npackage:com.example.beta\n",
    }));
    const page = await send("apps.list", { cursor: 0, limit: 1 });
    expect(commands()).toEqual(["pm list packages -3"]);
    expect(page).toMatchObject({
      total: 2,
      nextCursor: 1,
      applications: [{ packageName: "com.example.alpha" }],
    });
  });

  it("launches the resolved launcher component and audits it", async () => {
    const { send, commands, audits } = await setup((command) =>
      command.startsWith("cmd package resolve-activity")
        ? { stdout: "priority=0 preferredOrder=0\ncom.example.alpha/.Main\n" }
        : { stdout: "Starting: Intent { cmp=com.example.alpha/.Main }\n" },
    );
    await expect(
      send("app.launch", { packageName: "com.example.alpha" }),
    ).resolves.toEqual({});
    expect(commands()).toEqual([
      "cmd package resolve-activity --brief 'com.example.alpha'",
      "am start -n 'com.example.alpha/.Main'",
    ]);
    expect(audits).toEqual([
      {
        action: "stf.control.app-launch",
        metadata: { packageName: "com.example.alpha", resolved: true },
      },
    ]);
  });

  it("classifies a launch failure printed on stderr with exit 0", async () => {
    const { send } = await setup((command) =>
      command.startsWith("cmd package")
        ? { stdout: "No activity found\n" }
        : { stderr: "Error: Activity class {x/y} does not exist.\n" },
    );
    await expect(
      send("app.launch", {
        packageName: "com.example.alpha",
        activity: ".Missing",
      }),
    ).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      reason: "设备拒绝启动该应用，可能是启动组件不存在或被停用",
    });
  });

  it("stops and clears data, acking clear-data only on Success", async () => {
    const { send, commands } = await setup((command) =>
      command.startsWith("pm clear com.example.alpha")
        ? { stdout: "Success\n" }
        : command.startsWith("pm clear")
          ? { stdout: "Failed\n" }
          : {},
    );
    await send("app.stop", { packageName: "com.example.alpha" });
    await send("app.clear-data", { packageName: "com.example.alpha" });
    await expect(
      send("app.clear-data", { packageName: "com.example.gone" }),
    ).rejects.toMatchObject({ reason: "设备上没有这个应用" });
    expect(commands()).toEqual([
      "am force-stop com.example.alpha",
      "pm clear com.example.alpha",
      "pm clear com.example.gone",
    ]);
  });

  it("refuses to clear the STF agent", async () => {
    const { send, commands } = await setup(() => ({ stdout: "Success\n" }));
    await expect(
      send("app.clear-data", { packageName: "jp.co.cyberagent.stf" }),
    ).rejects.toMatchObject({ code: "STF_COMMAND_FAILED" });
    expect(commands()).toEqual([]);
  });

  it("uninstalls only on Success and maps DELETE_FAILED_* to its reason", async () => {
    const { send, audits } = await setup((command) =>
      command === "pm uninstall com.example.alpha"
        ? { stdout: "Success\n" }
        : { stdout: "Failure [DELETE_FAILED_INTERNAL_ERROR]\n" },
    );
    await send("app.uninstall", { packageName: "com.example.alpha" });
    await expect(
      send("app.uninstall", { packageName: "com.example.system" }),
    ).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      reason: "DELETE_FAILED_INTERNAL_ERROR：设备卸载该应用失败",
    });
    expect(audits.map((entry) => entry.action)).toEqual([
      "stf.control.app-uninstall",
    ]);
  });

  it("rejects a package name that bypassed the contract before any shell", async () => {
    const { backend, commands } = await setup(() => ({}));
    await expect(
      backend.handle({
        version: 1,
        id: "msg_00000001",
        sequence: 1,
        type: "app.stop",
        payload: { packageName: "com.x; rm -rf /" },
      } as Phase4ClientMessage),
    ).rejects.toThrow(/不是合法的包名/);
    expect(commands()).toEqual([]);
  });

  it("opens a settings shortcut by intent and fails when the target is missing", async () => {
    const { send, commands } = await setup((command) =>
      command.startsWith("cmd package")
        ? { stdout: "No activity found\n" }
        : {
            stdout: "Starting: Intent { act=android.settings.WIFI_SETTINGS }\n",
          },
    );
    await expect(
      send("settings.shortcut", { shortcut: "wifi" }),
    ).resolves.toEqual({
      shortcut: "wifi",
      fallback: null,
    });
    await expect(
      send("settings.shortcut", { shortcut: "browser" }),
    ).rejects.toMatchObject({ reason: "该设备未安装浏览器" });
    expect(commands()[0]).toBe("am start -a android.settings.WIFI_SETTINGS");
  });
});

describe("shell, URL and power", () => {
  it("returns shell output, the exit status and folds stderr in", async () => {
    const { send, commands, audits } = await setup(() => ({
      stdout: "out\nerr\n",
      exit: 3,
    }));
    await expect(
      send("shell.command", { command: "ls /x; echo out" }),
    ).resolves.toEqual({ output: "out\nerr\n", truncated: false, exitCode: 3 });
    expect(commands()).toEqual(["{ ls /x; echo out\n} 2>&1"]);
    // Content never reaches the audit, only its size.
    expect(audits).toEqual([
      {
        action: "stf.control.shell-command",
        metadata: { bytes: 8, truncated: false },
      },
    ]);
  });

  it("keeps the last 32 KiB of a long output and says so", async () => {
    const big = `${"a".repeat(40 * 1024)}END`;
    const { send } = await setup(() => ({ stdout: big }));
    const result = await send("shell.command", { command: "cat big" });
    expect(result.truncated).toBe(true);
    expect(String(result.output)).toHaveLength(32 * 1024);
    expect(String(result.output).endsWith("END")).toBe(true);
  });

  it("opens a URL quoted, with a validated browser, and rejects a bad browser", async () => {
    const { send, commands, audits } = await setup(() => ({
      stdout: "Starting: Intent { act=android.intent.action.VIEW }\n",
    }));
    await send("url.open", {
      url: "https://example.com/a?b=c&d='e'",
      browser: "org.chromium.webview_shell",
    });
    expect(commands()).toEqual([
      "am start -a android.intent.action.VIEW -d 'https://example.com/a?b=c&d='\\''e'\\''' -p org.chromium.webview_shell",
    ]);
    expect(audits[0]).toEqual({
      action: "stf.control.url-open",
      metadata: { scheme: "https" },
    });
    await expect(
      send("url.open", { url: "https://example.com", browser: "x;reboot" }),
    ).rejects.toMatchObject({ reason: "浏览器包名不合法" });
    expect(commands()).toHaveLength(1);
  });

  it("reboots through the reboot: service and powers off with reboot -p", async () => {
    const { send, services, commands } = await setup(() => ({}));
    await expect(
      send("device.reboot", { confirm: "ANDROID_REBOOT" }),
    ).resolves.toEqual({ kind: "android-device-reboot", phase: "accepted" });
    expect(services).toContain("reboot:");
    await expect(
      send("device.power-off", { confirm: "ANDROID_POWER_OFF" }),
    ).resolves.toMatchObject({ phase: "accepted" });
    expect(commands()).toEqual(["reboot -p"]);
  });
});

describe("device facts, settings and accounts", () => {
  it("reports display size, rotation and probe facts, with radios not applicable", async () => {
    const { send, events } = await setup(() => ({
      stdout: [
        "version=14",
        "sdk=34",
        "abi=x86_64",
        "manufacturer=Google",
        "model=Pixel 8",
        "cpuCores=8",
        "wmSize=Override size: 720x1280",
        "wmDensity=Physical density: 320",
        "userRotation=1",
        "",
      ].join("\n"),
    }));
    await expect(send("device-info.get", { reprobe: false })).resolves.toEqual({
      reprobing: false,
    });
    const info = events.find((event) => event.type === "device-info")
      ?.payload as {
      fields: Record<string, { state: string; value: unknown }>;
    };
    expect(info.fields.displayWidth).toEqual({
      state: "supported",
      value: 720,
    });
    expect(info.fields.displayHeight).toEqual({
      state: "supported",
      value: 1280,
    });
    expect(info.fields.rotation).toEqual({ state: "supported", value: 90 });
    expect(info.fields.sdk).toEqual({ state: "supported", value: 34 });
    expect(info.fields.battery?.state).toBe("not-applicable");
    expect(info.fields.sim?.state).toBe("not-applicable");
    expect(info.fields.displaySecure?.state).toBe("unknown");
  });

  it("refuses device settings and account changes without touching the device", async () => {
    const { send, commands } = await setup(() => ({}));
    await expect(
      send("device-settings.get", { setting: "wifi" }),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
    await expect(
      send("device-settings.set", { setting: "ringer", value: "SILENT" }),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
    await expect(
      send("store-account.remove", { type: "com.google", account: "a@b.c" }),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
    await expect(send("store-account.add", {})).rejects.toMatchObject({
      code: "VAULT_UNAVAILABLE",
    });
    expect(commands()).toEqual([]);
  });

  it.each(["13", "14-gms"])(
    "lists Google accounts from the Android %s dumpsys account recording",
    async (version) => {
      const recording = readFileSync(
        new URL(
          `../fixtures/adb/${version}/dumpsys-account.txt`,
          import.meta.url,
        ),
        "utf8",
      );
      const { send } = await setup(() => ({ stdout: recording }));
      const result = await send("store-account.list");
      expect(result).toEqual({ accounts: parseGoogleAccounts(recording) });
      expect((result.accounts as string[]).length).toBe(
        version === "14-gms" ? 1 : 0,
      );
    },
  );

  it("parses account names and caps them at 100 (构造)", () => {
    const many = Array.from(
      { length: 120 },
      (_, index) => `    Account {name=u${index}@example.com, type=com.google}`,
    ).join("\n");
    expect(parseGoogleAccounts(many)).toHaveLength(100);
    expect(
      parseGoogleAccounts(
        "Account {name=a@example.com, type=com.google}\nAccount {name=b, type=com.other}\nAccount {name=a@example.com, type=com.google}",
      ),
    ).toEqual(["a@example.com"]);
    expect(rotationDegrees("3\n")).toBe(270);
    expect(rotationDegrees("null")).toBeNull();
  });
});
