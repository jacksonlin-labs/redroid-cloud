import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { handleServiceAdb } from "./service-adb.js";
import { Phase5ContentRegistry } from "./phase5-content.js";

const SERVICE_KEY = "k".repeat(48);
const SERIAL = "127.0.0.1:56001";
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);

const directories: string[] = [];
const directory = () => {
  const value = mkdtempSync(join(tmpdir(), "redroid-service-adb-"));
  directories.push(value);
  return value;
};

afterEach(() => {
  for (const value of directories.splice(0))
    rmSync(value, { recursive: true, force: true });
});

class CollectingResponse extends Writable {
  status = 0;
  headers: Record<string, string | number> = {};
  readonly chunks: Buffer[] = [];

  writeHead(status: number, headers?: Record<string, string | number>) {
    this.status = status;
    this.headers = headers ?? {};
    return this;
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ) {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }

  body() {
    return Buffer.concat(this.chunks);
  }

  json(): Record<string, unknown> {
    return JSON.parse(this.body().toString("utf8")) as Record<string, unknown>;
  }
}

const post = async (
  path: string,
  body: unknown,
  overrides: {
    headers?: Record<string, string>;
    exec?: (input: { serial: string; command: string }) => Promise<Buffer>;
    capture?: (input: { serial: string }) => Promise<Buffer>;
    serviceKey?: string;
    registry?: Phase5ContentRegistry;
    push?: (options: {
      remotePath: string;
      source: NodeJS.ReadableStream;
    }) => Promise<{ bytes: number }>;
  } = {},
) => {
  const payload = JSON.stringify(body);
  const request = Object.assign(Readable.from([Buffer.from(payload)]), {
    method: "POST",
    url: path,
    headers: {
      "content-type": "application/json",
      "x-redroid-bridge-key": SERVICE_KEY,
      host: "bridge.internal",
      ...overrides.headers,
    },
  }) as unknown as IncomingMessage;
  const response = new CollectingResponse();
  const exec = overrides.exec ?? vi.fn(async () => Buffer.from("ok"));
  const handled = await handleServiceAdb(
    request,
    response as unknown as ServerResponse,
    {
      serviceKey: overrides.serviceKey ?? SERVICE_KEY,
      adbHost: "127.0.0.1",
      adbPort: 5037,
      exec,
      capture: overrides.capture,
      registry: overrides.registry,
      push: overrides.push as never,
    },
  );
  return { handled, response, exec };
};

const upload = async (
  serial: string,
  bytes: Buffer,
  options: {
    registry: Phase5ContentRegistry;
    serviceKey?: string;
    maxUploadBytes?: number;
  },
) => {
  const request = Object.assign(Readable.from([bytes]), {
    method: "POST",
    url: `/bridge/v1/service/adb/content?serial=${encodeURIComponent(serial)}&fileName=app.apk`,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.length),
      "x-redroid-bridge-key": options.serviceKey ?? SERVICE_KEY,
      host: "bridge.internal",
    },
  }) as unknown as IncomingMessage;
  const response = new CollectingResponse();
  await handleServiceAdb(request, response as unknown as ServerResponse, {
    serviceKey: SERVICE_KEY,
    adbHost: "127.0.0.1",
    adbPort: 5037,
    registry: options.registry,
    maxUploadBytes: options.maxUploadBytes,
  });
  return response;
};

describe("unattended service-key ADB", () => {
  it("runs a shell command over exec-out for a published loopback serial", async () => {
    const exec = vi.fn(async (input: { serial: string; command: string }) => {
      expect(input).toEqual({ serial: SERIAL, command: "id" });
      return Buffer.from("uid=2000(shell)");
    });
    const { handled, response } = await post(
      "/bridge/v1/service/adb/shell",
      { serial: SERIAL, command: "id" },
      { exec },
    );
    expect(handled).toBe(true);
    expect(response.status).toBe(200);
    expect(response.json().data).toMatchObject({
      stdout: "uid=2000(shell)",
      exitCode: 0,
    });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it("returns exec-out bytes without a control ticket or session header", async () => {
    const exec = vi.fn(async () => Buffer.from("<hierarchy/>"));
    const { handled, response } = await post(
      "/bridge/v1/service/adb/exec-out",
      { serial: SERIAL, command: "uiautomator dump /dev/tty" },
      { exec },
    );
    expect(handled).toBe(true);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/octet-stream/);
    expect(response.body().toString("utf8")).toBe("<hierarchy/>");
    expect(exec).toHaveBeenCalledWith({
      serial: SERIAL,
      command: "uiautomator dump /dev/tty",
    });
  });

  it("captures a screenshot and serves the PNG from a token URL without Referer", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const capture = vi.fn(async (input: { serial: string }) => {
      expect(input.serial).toBe(SERIAL);
      return PNG;
    });
    const { handled, response } = await post(
      "/bridge/v1/service/adb/screenshot",
      { serial: SERIAL },
      { capture, registry },
    );
    expect(handled).toBe(true);
    expect(response.status).toBe(201);
    const payload = response.json().data as {
      id: string;
      downloadUrl: string;
      size: number;
    };
    expect(payload.size).toBe(PNG.length);
    expect(payload.downloadUrl).toMatch(
      new RegExp(
        `^/bridge/v1/service/content/${payload.id}\\?token=[A-Za-z0-9_-]{32,}$`,
      ),
    );

    const download = new CollectingResponse();
    const downloaded = await handleServiceAdb(
      {
        method: "GET",
        url: payload.downloadUrl,
        headers: { host: "bridge.internal" },
      } as IncomingMessage,
      download as unknown as ServerResponse,
      {
        serviceKey: SERVICE_KEY,
        adbHost: "127.0.0.1",
        adbPort: 5037,
        registry,
      },
    );
    expect(downloaded).toBe(true);
    expect(download.status).toBe(200);
    expect(download.body().equals(PNG)).toBe(true);
  });

  it("refuses a missing or wrong service key without opening ADB", async () => {
    const exec = vi.fn();
    const missing = await post(
      "/bridge/v1/service/adb/shell",
      { serial: SERIAL, command: "id" },
      { headers: { "x-redroid-bridge-key": "" }, exec },
    );
    expect(missing.response.status).toBe(403);
    expect(missing.response.json().error).toMatchObject({
      code: "ORIGIN_NOT_ALLOWED",
    });
    expect(exec).not.toHaveBeenCalled();

    const forged = await post(
      "/bridge/v1/service/adb/shell",
      { serial: SERIAL, command: "id" },
      { headers: { "x-redroid-bridge-key": "w".repeat(48) }, exec },
    );
    expect(forged.response.status).toBe(403);
    expect(forged.response.json().error).toMatchObject({
      code: "CONTROL_TICKET_INVALID",
    });
    expect(exec).not.toHaveBeenCalled();
  });

  it("rejects a non-loopback serial before opening a socket", async () => {
    const exec = vi.fn();
    const { response } = await post(
      "/bridge/v1/service/adb/shell",
      { serial: "10.0.0.5:5555", command: "id" },
      { exec },
    );
    expect(response.status).toBe(403);
    expect(response.json().error).toMatchObject({
      code: "ADB_TARGET_REJECTED",
    });
    expect(exec).not.toHaveBeenCalled();
  });
});

describe("service content upload for automation jobs", () => {
  // adbSyncPush reads the whole file before install; a fake must too, or the
  // lazily opened stream races the discard that follows a successful install.
  const drainPush = async (options: { source: NodeJS.ReadableStream }) => {
    let bytes = 0;
    for await (const chunk of options.source) bytes += (chunk as Buffer).length;
    return { bytes };
  };
  const APK = Buffer.from("PK\u0003\u0004 not really an apk");

  it("binds an upload to one serial and discards it once installed", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const uploaded = await upload(SERIAL, APK, { registry });
    expect(uploaded.status).toBe(201);
    const id = (uploaded.json().data as { id: string; size: number }).id;
    expect((uploaded.json().data as { size: number }).size).toBe(APK.length);

    const other = await post(
      "/bridge/v1/service/adb/app/install",
      { serial: "127.0.0.1:56002", contentId: id },
      { registry, push: drainPush },
    );
    expect(other.response.json().error).toMatchObject({
      code: "TARGET_MISMATCH",
    });

    const exec = vi.fn(async () => Buffer.from("Success"));
    const installed = await post(
      "/bridge/v1/service/adb/app/install",
      { serial: SERIAL, contentId: id },
      { registry, exec, push: drainPush },
    );
    expect(installed.response.status).toBe(201);

    const again = await post(
      "/bridge/v1/service/adb/app/install",
      { serial: SERIAL, contentId: id },
      { registry, exec, push: drainPush },
    );
    expect(again.response.json().error).toMatchObject({
      code: "CONTENT_RETENTION_EXPIRED",
    });
  });

  it("returns pm install's own reason when the device refuses the APK", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const uploaded = await upload(SERIAL, APK, { registry });
    const id = (uploaded.json().data as { id: string }).id;
    const commands: string[] = [];
    const exec = vi.fn(async (input: { command: string }) => {
      commands.push(input.command);
      return Buffer.from(
        input.command.startsWith("pm install")
          ? "Error: Failed to parse APK file: Requires newer sdk version #34 (current version is #33)\n"
          : "",
      );
    });
    const refused = await post(
      "/bridge/v1/service/adb/app/install",
      { serial: SERIAL, contentId: id },
      { registry, exec, push: drainPush },
    );
    expect(refused.response.json().error).toMatchObject({
      code: "STF_COMMAND_FAILED",
    });
    expect(
      (refused.response.json().error as { message: string }).message,
    ).toContain("Requires newer sdk version #34 (current version is #33)");
    expect(
      commands.find((command) => command.startsWith("pm install")),
    ).toMatch(/ 2>&1$/);
  });

  it("refuses an upload without the service key", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const response = await upload(SERIAL, APK, {
      registry,
      serviceKey: "w".repeat(48),
    });
    expect(response.status).toBe(403);
  });

  it("rejects an upload over the size limit and keeps nothing", async () => {
    const root = directory();
    const registry = new Phase5ContentRegistry(root);
    const response = await upload(SERIAL, APK, {
      registry,
      maxUploadBytes: APK.length - 1,
    });
    expect(response.json().error).toMatchObject({ code: "CONTENT_TOO_LARGE" });
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(root)).toEqual([]);
  });

  it("rejects a non-loopback serial", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const response = await upload("10.0.0.5:5555", APK, { registry });
    expect(response.json().error).toMatchObject({
      code: "ADB_TARGET_REJECTED",
    });
  });
});
