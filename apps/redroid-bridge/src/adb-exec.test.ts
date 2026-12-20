import { afterEach, describe, expect, it } from "vitest";

import { AdbExecutor } from "./adb-exec.js";
import {
  shellFrame,
  startFakeAdbServer,
  until,
  type FakeAdbConnection,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

const SERIAL = "127.0.0.1:56000";

/**
 * A fake 5038: features for `host-serial`, OKAY for the transport, and the
 * service reply from `onService` (which receives the service string).
 */
const fake = async (
  features: string,
  onService: (service: string, connection: FakeAdbConnection) => void,
) => {
  server = await startFakeAdbServer((service, connection) => {
    if (service === `host-serial:${SERIAL}:features`)
      connection.reply(features);
    else if (service.startsWith("host:transport:")) connection.okay();
    else onService(service, connection);
  });
  return new AdbExecutor({ host: "127.0.0.1", port: server.port });
};

describe("runShell over shell protocol v2 (构造, layout as recorded on LAN)", () => {
  it("separates stdout, stderr and the exit status", async () => {
    const adb = await fake("shell_v2,cmd,ls_v2", (service, connection) => {
      expect(service).toBe("shell,v2,raw:ls /sdcard/missing");
      connection.socket.end(
        Buffer.concat([
          Buffer.from("OKAY"),
          shellFrame(1, "partial out\n"),
          shellFrame(2, "ls: /sdcard/missing: No such file or directory\n"),
          shellFrame(3, Buffer.from([1])),
        ]),
      );
    });
    const result = await adb.runShell(SERIAL, "ls /sdcard/missing", {
      timeoutMs: 1_000,
      maxBytes: 1024,
    });
    expect(result.stdout.toString()).toBe("partial out\n");
    expect(result.stderr.toString()).toBe(
      "ls: /sdcard/missing: No such file or directory\n",
    );
    expect(result.exitCode).toBe(1);
    expect(result.truncated).toBe(false);
  });

  it("decodes frames split at every byte boundary", async () => {
    const bytes = Buffer.concat([
      Buffer.from("OKAY"),
      shellFrame(1, "33\n"),
      shellFrame(3, Buffer.from([0])),
    ]);
    const adb = await fake("shell_v2", (_service, connection) => {
      let index = 0;
      const timer = setInterval(() => {
        connection.socket.write(bytes.subarray(index, index + 1));
        index += 1;
        if (index === bytes.length) {
          clearInterval(timer);
          connection.socket.end();
        }
      }, 1);
    });
    const result = await adb.runShell(SERIAL, "getprop ro.build.version.sdk", {
      timeoutMs: 2_000,
      maxBytes: 64,
    });
    expect(result.stdout.toString()).toBe("33\n");
    expect(result.exitCode).toBe(0);
  });

  it("falls back to exec: without shell_v2 and reports no exit status", async () => {
    const adb = await fake("cmd,ls_v2", (service, connection) => {
      expect(service).toBe("exec:getprop ro.build.version.sdk");
      connection.socket.end("OKAY33\n");
    });
    const result = await adb.runShell(SERIAL, "getprop ro.build.version.sdk", {
      timeoutMs: 1_000,
      maxBytes: 64,
    });
    expect(result).toEqual({
      stdout: Buffer.from("33\n"),
      stderr: Buffer.alloc(0),
      exitCode: null,
      truncated: false,
    });
  });

  it("keeps the head or the tail of an over-long output and marks it", async () => {
    const output = "0123456789".repeat(10);
    const adb = await fake("shell_v2", (_service, connection) =>
      connection.socket.end(
        Buffer.concat([
          Buffer.from("OKAY"),
          shellFrame(1, output.slice(0, 55)),
          shellFrame(1, output.slice(55)),
          shellFrame(3, Buffer.from([0])),
        ]),
      ),
    );
    const head = await adb.runShell(SERIAL, "x", {
      timeoutMs: 1_000,
      maxBytes: 16,
    });
    expect(head.stdout.toString()).toBe(output.slice(0, 16));
    expect(head.truncated).toBe(true);
    expect(head.exitCode).toBe(0);
    const tail = await adb.runShell(SERIAL, "x", {
      timeoutMs: 1_000,
      maxBytes: 16,
      keep: "tail",
    });
    expect(tail.stdout.toString()).toBe(output.slice(-16));
    expect(tail.truncated).toBe(true);
  });

  it("times out with SHELL_TIMEOUT and closes the connection", async () => {
    const adb = await fake("shell_v2", (_service, connection) =>
      connection.socket.write(
        Buffer.concat([Buffer.from("OKAY"), shellFrame(1, "never ends")]),
      ),
    );
    await expect(
      adb.runShell(SERIAL, "sleep 100", { timeoutMs: 50, maxBytes: 64 }),
    ).rejects.toMatchObject({ code: "SHELL_TIMEOUT" });
    const fakeServer = server as FakeAdbServer;
    // features query + the command connection
    await until(() => fakeServer.closed() === 2);
  });

  it("cancels on abort", async () => {
    const adb = await fake("shell_v2", (_service, connection) =>
      connection.okay(),
    );
    const aborter = new AbortController();
    const pending = adb.runShell(SERIAL, "sleep 100", {
      timeoutMs: 5_000,
      maxBytes: 64,
      signal: aborter.signal,
    });
    await until(() => (server?.connections.length ?? 0) === 2);
    aborter.abort();
    await expect(pending).rejects.toMatchObject({ code: "TRANSFER_CANCELED" });
  });

  it("reads the feature set once per serial while it is fresh", async () => {
    const adb = await fake("shell_v2", (_service, connection) =>
      connection.socket.end(
        Buffer.concat([Buffer.from("OKAY"), shellFrame(3, Buffer.from([0]))]),
      ),
    );
    await adb.runShell(SERIAL, "true", { timeoutMs: 1_000, maxBytes: 1 });
    await adb.runShell(SERIAL, "true", { timeoutMs: 1_000, maxBytes: 1 });
    const services = server?.connections.flatMap((c) => c.services) ?? [];
    expect(
      services.filter((service) => service.endsWith(":features")),
    ).toHaveLength(1);
  });

  it("rejects a NUL byte and an empty command before dialling", async () => {
    const adb = await fake("shell_v2", () => undefined);
    await expect(
      adb.runShell(SERIAL, "id\0rm", { timeoutMs: 100, maxBytes: 1 }),
    ).rejects.toMatchObject({ code: "ADB_PROTOCOL_ERROR" });
    await expect(
      adb.runShell(SERIAL, "", { timeoutMs: 100, maxBytes: 1 }),
    ).rejects.toMatchObject({ code: "ADB_PROTOCOL_ERROR" });
    expect(server?.connections).toHaveLength(0);
  });

  it("rejects a non-loopback serial", async () => {
    const adb = await fake("shell_v2", () => undefined);
    await expect(
      adb.runShell("10.1.2.3:5555", "id", { timeoutMs: 100, maxBytes: 1 }),
    ).rejects.toMatchObject({ code: "ADB_TARGET_REJECTED" });
  });
});

describe("streamExec", () => {
  it("delivers binary chunks as they arrive and resolves at EOF", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const adb = await fake("shell_v2", (service, connection) => {
      expect(service).toBe("exec:screencap -p");
      connection.socket.write(Buffer.concat([Buffer.from("OKAY"), png]));
      setTimeout(() => connection.socket.end(Buffer.from([0, 0xff])), 10);
    });
    const chunks: Buffer[] = [];
    const end = await adb.streamExec(
      SERIAL,
      "screencap -p",
      (chunk) => chunks.push(chunk),
      new AbortController().signal,
    );
    expect(end).toBe("eof");
    expect(Buffer.concat(chunks)).toEqual(
      Buffer.concat([png, Buffer.from([0, 0xff])]),
    );
  });

  it("stops and closes the stream on abort", async () => {
    const adb = await fake("shell_v2", (_service, connection) => {
      connection.okay();
      const timer = setInterval(() => {
        if (connection.socket.destroyed) clearInterval(timer);
        else connection.socket.write("line\n");
      }, 5);
    });
    const aborter = new AbortController();
    let received = 0;
    const pending = adb.streamExec(
      SERIAL,
      "logcat -B",
      () => {
        received += 1;
        if (received === 3) aborter.abort();
      },
      aborter.signal,
    );
    await expect(pending).resolves.toBe("aborted");
    const fakeServer = server as FakeAdbServer;
    await until(() => fakeServer.closed() === 1);
  });

  it("ends with the onChunk error instead of an unhandled throw", async () => {
    const adb = await fake("shell_v2", (_service, connection) =>
      connection.socket.write("OKAYgarbage"),
    );
    await expect(
      adb.streamExec(
        SERIAL,
        "logcat -B",
        () => {
          throw Object.assign(new Error("corrupt"), {
            code: "ADB_PROTOCOL_ERROR",
          });
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "ADB_PROTOCOL_ERROR" });
  });
});
