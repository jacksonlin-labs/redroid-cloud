/**
 * The ADB primitives against bytes recorded on LAN devices (SR-T4,
 * apps/redroid-bridge/fixtures/adb/<version>/). Every version directory present
 * is exercised; the fake 5038 replays a recording verbatim after the request
 * it answered.
 */

import { readdirSync, readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { AdbExecutor } from "./adb-exec.js";
import {
  deviceFeatures,
  listDevices,
  parseDevicesLong,
  readHostReply,
} from "./adb-host.js";
import { AdbReverse } from "./adb-reverse.js";
import { adbSyncList, adbSyncStat } from "./adb-sync.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

const root = new URL("../fixtures/adb/", import.meta.url);
const versions = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const fixture = (version: string, name: string) =>
  readFileSync(new URL(`${version}/${name}`, root));
const SERIAL = "127.0.0.1:56000";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

/** Transport OKAY, then the recording as the reply to `service`. */
const replay = async (recording: Buffer, features = "shell_v2,ls_v2") => {
  server = await startFakeAdbServer((service, connection) => {
    if (service.endsWith(":features")) connection.reply(features);
    else if (service.startsWith("host:transport:")) connection.okay();
    else connection.socket.end(recording);
  });
  return { host: "127.0.0.1", port: server.port };
};

/** Transport + sync OKAYs, then the recording as the reply to one request. */
const replaySync = async (recording: Buffer) => {
  server = await startFakeAdbServer((service, connection) => {
    if (service.startsWith("host:transport:")) connection.okay();
    else if (service === "sync:") {
      connection.okay();
      let answered = false;
      connection.raw(() => {
        if (answered) return;
        answered = true;
        connection.socket.write(recording);
      });
    }
  });
  return { host: "127.0.0.1", port: server.port, serial: SERIAL };
};

it("has recordings to test against", () => {
  expect(versions.length).toBeGreaterThanOrEqual(2);
});

describe.each(versions)("Android %s recordings", (version) => {
  it("parses host:devices-l and the feature set", async () => {
    const reply = readHostReply(fixture(version, "host-devices-l.bin"));
    expect(reply.status).toBe("ok");
    const devices = parseDevicesLong(
      reply.status === "ok" ? reply.payload.toString() : "",
    );
    expect(devices.length).toBeGreaterThan(0);
    for (const device of devices) {
      expect(device.serial).toMatch(/^127\.0\.0\.1:\d+$/);
      expect(device.state).toBe("device");
      expect(device.properties.transport_id).toMatch(/^\d+$/);
    }
    // listDevices over a socket gives the same answer as parsing the bytes.
    server = await startFakeAdbServer((_service, connection) =>
      connection.socket.end(fixture(version, "host-devices-l.bin")),
    );
    expect(await listDevices({ host: "127.0.0.1", port: server.port })).toEqual(
      devices,
    );
    await server.close();
    server = await startFakeAdbServer((_service, connection) =>
      connection.socket.end(fixture(version, "host-features.bin")),
    );
    const features = await deviceFeatures(
      { host: "127.0.0.1", port: server.port },
      SERIAL,
    );
    for (const feature of ["shell_v2", "ls_v2", "stat_v2", "cmd"])
      expect(features.has(feature)).toBe(true);
  });

  it("splits shell v2 stdout, stderr and the exit status", async () => {
    const sdk = new AdbExecutor(
      await replay(fixture(version, "shell-v2-getprop-sdk.bin")),
    );
    const ok = await sdk.runShell(SERIAL, "getprop ro.build.version.sdk", {
      timeoutMs: 2_000,
      maxBytes: 1024,
    });
    expect(ok.stdout.toString()).toMatch(/^3[0-9]\n$/);
    expect(ok.stderr.length).toBe(0);
    expect(ok.exitCode).toBe(0);
    await server?.close();
    const failing = new AdbExecutor(
      await replay(fixture(version, "shell-v2-stderr-exit.bin")),
    );
    const missing = await failing.runShell(SERIAL, "ls /sdcard/missing", {
      timeoutMs: 2_000,
      maxBytes: 1024,
    });
    expect(missing.stdout.length).toBe(0);
    expect(missing.stderr.toString()).toContain("No such file or directory");
    expect(missing.exitCode).toBe(1);
  });

  it("reads wm size and user_rotation as recorded", async () => {
    const size = await new AdbExecutor(
      await replay(fixture(version, "shell-v2-wm-size.bin")),
    ).runShell(SERIAL, "wm size", { timeoutMs: 2_000, maxBytes: 1024 });
    expect(size.stdout.toString()).toMatch(/Physical size: \d+x\d+/);
    await server?.close();
    const rotation = await new AdbExecutor(
      await replay(fixture(version, "shell-v2-user-rotation.bin")),
    ).runShell(SERIAL, "settings get system user_rotation", {
      timeoutMs: 2_000,
      maxBytes: 64,
    });
    expect(rotation.stdout.toString().trim()).toMatch(/^[0-3]$/);
  });

  it("falls back to exec: output when the device has no shell_v2", async () => {
    const adb = new AdbExecutor(
      await replay(fixture(version, "exec-getprop-sdk.bin"), "cmd,ls_v2"),
    );
    const result = await adb.runShell(SERIAL, "getprop ro.build.version.sdk", {
      timeoutMs: 2_000,
      maxBytes: 64,
    });
    expect(result.stdout.toString()).toMatch(/^3[0-9]\n$/);
    expect(result.exitCode).toBeNull();
  });

  it("lists /sdcard/ with LIS2 and LIST to the same names", async () => {
    const v2 = await adbSyncList({
      ...(await replaySync(fixture(version, "sync-lis2-sdcard.bin"))),
      remotePath: "/sdcard/",
      v2: true,
      maxEntries: 1000,
    });
    await server?.close();
    const v1 = await adbSyncList({
      ...(await replaySync(fixture(version, "sync-list-sdcard.bin"))),
      remotePath: "/sdcard/",
      v2: false,
      maxEntries: 1000,
    });
    const names = (entries: { name: string }[]) =>
      entries.map((entry) => entry.name).sort();
    expect(names(v2.entries)).toEqual(names(v1.entries));
    for (const directory of ["Android", "DCIM", "Download"])
      expect(names(v2.entries)).toContain(directory);
    const download = v2.entries.find((entry) => entry.name === "Download");
    expect((download?.mode ?? 0) & 0o170000).toBe(0o040000);
    expect(download?.mtime).toBeGreaterThan(1_600_000_000);
    expect(v2.truncated || v1.truncated).toBe(false);
  });

  it("sees /sdcard as a symlink with STAT and LST2 and as a directory with STA2", async () => {
    const v1 = await adbSyncStat({
      ...(await replaySync(fixture(version, "sync-stat-sdcard.bin"))),
      remotePath: "/sdcard",
      v2: false,
    });
    expect(v1.mode & 0o170000).toBe(0o120000);
    await server?.close();
    const lstat = await adbSyncStat({
      ...(await replaySync(fixture(version, "sync-lst2-sdcard.bin"))),
      remotePath: "/sdcard",
      v2: true,
    });
    expect(lstat.mode & 0o170000).toBe(0o120000);
    await server?.close();
    const stat = await adbSyncStat({
      ...(await replaySync(fixture(version, "sync-sta2-sdcard.bin"))),
      remotePath: "/sdcard",
      v2: true,
      follow: true,
    });
    expect(stat.mode & 0o170000).toBe(0o040000);
    await server?.close();
    const missing = await adbSyncStat({
      ...(await replaySync(fixture(version, "sync-sta2-missing.bin"))),
      remotePath: "/sdcard/missing",
      v2: true,
      follow: true,
    });
    expect(missing).toMatchObject({ exists: false, error: 2 });
  });

  it("reads every reverse-forward reply as recorded", async () => {
    const run = async <T>(
      name: string,
      call: (adb: AdbReverse) => Promise<T>,
    ) => {
      const adb = new AdbReverse(await replay(fixture(version, name)));
      try {
        return await call(adb);
      } finally {
        await server?.close();
        server = null;
      }
    };
    await expect(
      run("reverse-forward.bin", (adb) => adb.create(SERIAL, 38622, 38622)),
    ).resolves.toBeUndefined();
    await expect(
      run("reverse-forward-rebind-fail.bin", (adb) =>
        adb.create(SERIAL, 38622, 38622),
      ),
    ).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      message: "cannot rebind existing socket",
    });
    const listed = await run("reverse-list.bin", (adb) => adb.list(SERIAL));
    expect(listed).toHaveLength(1);
    expect(listed[0]?.remote).toBe(listed[0]?.local);
    expect(listed[0]?.remote).toMatch(/^tcp:\d+$/);
    await expect(
      run("reverse-killforward.bin", (adb) => adb.remove(SERIAL, 38622)),
    ).resolves.toBeUndefined();
    await expect(
      run("reverse-killforward-missing.bin", (adb) =>
        adb.remove(SERIAL, 38622),
      ),
    ).rejects.toMatchObject({ code: "STF_COMMAND_FAILED" });
    await expect(
      run("reverse-list-empty.bin", (adb) => adb.list(SERIAL)),
    ).resolves.toEqual([]);
  });
});
