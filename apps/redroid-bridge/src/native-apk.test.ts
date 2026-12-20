import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import {
  phase4ServerMessageSchema,
  type Phase4ClientMessage,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import { AdbExecutor } from "./adb-exec.js";
import {
  ACK_DEFERRED,
  type AuditMetadata,
  type DeviceChannel,
} from "./device-backend.js";
import { deviceApkPath, NativeApkInstaller } from "./native-apk.js";
import { Phase4UploadRegistry } from "./phase4-upload.js";
import {
  shellFrame,
  startFakeAdbServer,
  until,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

const apkFixture = new URL(
  "../fixtures/apk/manifest-deflate.apk",
  import.meta.url,
).pathname;
const grant: Phase4TicketGrant = {
  protocol: "redroid-control-v1",
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "ins-1",
  serial: "127.0.0.1:56000",
  capabilities: ["apps.install"],
  expiresAt: "2030-01-01T00:00:00.000Z",
  correlationId: "corr-1",
};

let server: FakeAdbServer | null = null;
let dir = "";
afterEach(async () => {
  await server?.close();
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/**
 * A fake 5038 that accepts a sync push (recording its bytes) and answers
 * shell commands from `shell(cmd)`; `holdPm` delays `pm install` until
 * released, so a cancel can arrive while it runs.
 */
const setup = async (options: {
  pm?: string;
  holdPm?: Promise<void>;
  storeLocally?: boolean;
  launch?: boolean;
}) => {
  const shells: string[] = [];
  const pushes: Array<{ path: string; bytes: number }> = [];
  server = await startFakeAdbServer((service, connection) => {
    if (service.endsWith(":features")) connection.reply("shell_v2,ls_v2");
    else if (service.startsWith("host:transport:")) connection.okay();
    else if (service === "sync:") {
      connection.okay();
      let buffered = Buffer.alloc(0);
      let target = "";
      let bytes = 0;
      connection.raw((chunk) => {
        buffered = Buffer.concat([buffered, chunk]);
        while (buffered.length >= 8) {
          const id = buffered.subarray(0, 4).toString("ascii");
          const length = buffered.readUInt32LE(4);
          if (id === "DONE") {
            buffered = buffered.subarray(8);
            pushes.push({ path: target, bytes });
            connection.socket.write(
              Buffer.concat([Buffer.from("OKAY"), Buffer.alloc(4)]),
            );
            continue;
          }
          if (id === "QUIT") {
            buffered = buffered.subarray(8);
            continue;
          }
          if (buffered.length < 8 + length) return;
          const body = buffered.subarray(8, 8 + length);
          buffered = buffered.subarray(8 + length);
          if (id === "SEND") target = body.toString("utf8").split(",")[0] ?? "";
          if (id === "DATA") bytes += body.length;
        }
      });
    } else if (service.startsWith("shell,v2,raw:")) {
      const command = service.slice("shell,v2,raw:".length);
      shells.push(command);
      const answer = (stdout: string) =>
        connection.socket.end(
          Buffer.concat([
            Buffer.from("OKAY"),
            shellFrame(1, stdout),
            shellFrame(3, Buffer.from([0])),
          ]),
        );
      if (command.startsWith("pm install"))
        void (options.holdPm ?? Promise.resolve()).then(() =>
          answer(options.pm ?? "Success\n"),
        );
      else if (command.startsWith("cmd package resolve-activity"))
        answer("cloud.redroid.fixture/.Main\n");
      else if (command.startsWith("am start")) answer("Starting: Intent {}\n");
      else answer("");
    }
  });
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const audits: Array<{
    action: string;
    metadata?: AuditMetadata;
    result?: string;
  }> = [];
  const replies: Array<Record<string, unknown> | undefined> = [];
  const failures: unknown[] = [];
  const channel = {
    grant,
    emit: (type: string, payload: Record<string, unknown>) => {
      phase4ServerMessageSchema.parse({ version: 1, type, payload });
      events.push({ type, payload });
    },
    audit: async (
      action: string,
      metadata?: AuditMetadata,
      result?: string,
    ) => {
      audits.push({
        action,
        ...(metadata ? { metadata } : {}),
        ...(result ? { result } : {}),
      });
    },
    reply: (_message: Phase4ClientMessage, payload?: Record<string, unknown>) =>
      replies.push(payload),
    fail: (_message: Phase4ClientMessage, error: unknown) =>
      failures.push(error),
    signal: new AbortController().signal,
  } as unknown as DeviceChannel;
  dir = mkdtempSync(path.join(tmpdir(), "sr-t11-"));
  const registry = new Phase4UploadRegistry(dir);
  const uploadRef = "44444444-4444-4444-8444-444444444444";
  const localPath = registry.apkPath(uploadRef);
  copyFileSync(apkFixture, localPath);
  const size = readFileSync(apkFixture).length;
  registry.put(
    {
      grant,
      href: "",
      manifest: {
        package: "cloud.redroid.fixture",
        application: { launcherActivities: [] },
      },
      fileName: "fixture.apk",
      size,
      launch: options.launch ?? false,
      contentSha256: "a".repeat(64),
      ...(options.storeLocally === false ? {} : { localPath }),
    },
    uploadRef,
  );
  const adbServer = { host: "127.0.0.1", port: server.port };
  const installer = new NativeApkInstaller(
    channel,
    new AdbExecutor(adbServer),
    adbServer,
    registry,
  );
  const message = (type: "app.install" | "app.install.cancel") =>
    ({
      version: 1,
      id: "msg_00000001",
      sequence: 1,
      type,
      payload: { uploadRef },
    }) as never;
  return {
    installer,
    registry,
    uploadRef,
    localPath,
    size,
    shells,
    pushes,
    events,
    audits,
    replies,
    failures,
    message,
  };
};

const progress = (
  events: Array<{ type: string; payload: Record<string, unknown> }>,
) =>
  events
    .filter((event) => event.type === "app.install.progress")
    .map((event) => event.payload.progress);

describe("native APK install", () => {
  it("pushes, installs with pm install -r, reports 0–90–100 and cleans up both copies", async () => {
    const t = await setup({});
    expect(t.installer.install(t.message("app.install"))).toBe(ACK_DEFERRED);
    await until(() => t.replies.length + t.failures.length > 0);
    expect(t.failures).toEqual([]);
    expect(t.replies).toEqual([{ state: "installed" }]);
    const remote = deviceApkPath(t.uploadRef);
    expect(t.pushes).toEqual([{ path: remote, bytes: t.size }]);
    expect(t.shells).toEqual([`pm install -r ${remote}`, `rm -f ${remote}`]);
    const values = progress(t.events) as number[];
    expect(values[0]).toBe(0);
    expect(values).toContain(90);
    expect(values.at(-1)).toBe(100);
    expect([...values].sort((a, b) => a - b)).toEqual(values);
    expect(t.registry.list(grant)[0]?.state).toBe("installed");
    expect(existsSync(t.localPath)).toBe(false);
    expect(t.audits).toEqual([
      {
        action: "stf.control.app-install",
        metadata: { bytes: t.size, launch: false },
      },
    ]);
  });

  it("launches the resolved activity when asked to", async () => {
    const t = await setup({ launch: true });
    t.installer.install(t.message("app.install"));
    await until(() => t.replies.length > 0);
    expect(t.replies).toEqual([{ state: "installed", launched: true }]);
    expect(t.shells).toContain("am start -n 'cloud.redroid.fixture/.Main'");
  });

  it("fails with the package manager's reason and still removes the device copy", async () => {
    const t = await setup({
      pm: "Failure [INSTALL_FAILED_OLDER_SDK: Requires newer sdk version]\n",
    });
    t.installer.install(t.message("app.install"));
    await until(() => t.failures.length > 0);
    expect(t.failures[0]).toMatchObject({
      code: "STF_COMMAND_FAILED",
      reason: "INSTALL_FAILED_OLDER_SDK：APK 要求的 Android 版本高于该设备",
    });
    expect(t.shells.at(-1)).toBe(`rm -f ${deviceApkPath(t.uploadRef)}`);
    expect(t.registry.list(grant)[0]).toMatchObject({
      state: "failed",
      errorCode: "STF_COMMAND_FAILED",
    });
    expect(existsSync(t.localPath)).toBe(false);
  });

  it("cancels while pushing: the push stops, nothing is installed, the record is canceled", async () => {
    const t = await setup({});
    t.installer.install(t.message("app.install"));
    await expect(
      t.installer.cancel(t.message("app.install.cancel")),
    ).resolves.toEqual({});
    await until(() => t.failures.length > 0);
    expect(t.failures[0]).toMatchObject({ code: "TRANSFER_CANCELED" });
    expect(t.shells.some((command) => command.startsWith("pm install"))).toBe(
      false,
    );
    expect(t.registry.list(grant)[0]?.state).toBe("canceled");
    expect(t.audits).toContainEqual({
      action: "stf.control.app-install",
      result: "canceled",
    });
  });

  it("refuses to cancel once pm install has started", async () => {
    let release = () => undefined as void;
    const holdPm = new Promise<void>((resolve) => {
      release = resolve;
    });
    const t = await setup({ holdPm });
    t.installer.install(t.message("app.install"));
    await until(() =>
      t.shells.some((command) => command.startsWith("pm install")),
    );
    await expect(
      t.installer.cancel(t.message("app.install.cancel")),
    ).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
    release();
    await until(() => t.replies.length > 0);
    expect(t.replies).toEqual([{ state: "installed" }]);
  });

  it("cancels an upload that was never installed", async () => {
    const t = await setup({});
    await t.installer.cancel(t.message("app.install.cancel"));
    expect(t.registry.list(grant)[0]?.state).toBe("canceled");
    expect(existsSync(t.localPath)).toBe(false);
    expect(t.pushes).toEqual([]);
  });

  it("refuses an upload that STF stored before the switch", async () => {
    const t = await setup({ storeLocally: false });
    expect(() => t.installer.install(t.message("app.install"))).toThrow(
      /upload not stored locally/,
    );
    expect(t.registry.list(grant)[0]?.state).toBe("failed");
  });
});
