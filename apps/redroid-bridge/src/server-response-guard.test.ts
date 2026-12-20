import type { Server } from "node:http";
import { request as httpRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BridgeStatus } from "./bridge-status.js";
import type { DeviceInventory } from "./device-inventory.js";
import { Phase5ContentRegistry } from "./phase5-content.js";
import { createStfBridgeServer } from "./server.js";
import type { StreamHub } from "./service-stream.js";

// SR-T37 LAN regression (rc-757a406e): a content download whose stream
// failed after its 200 went out answered again from the catch, the second
// writeHead threw ERR_HTTP_HEADERS_SENT out of the request listener, and the
// bridge exited mid-Ledger.

const KEY = "k".repeat(40);
const SESSION = "11111111-1111-4111-8111-111111111111";

const servers: Server[] = [];
const rejections: unknown[] = [];
const recordRejection = (reason: unknown) => {
  rejections.push(reason);
};
let lines: string[] = [];
beforeEach(() => {
  rejections.length = 0;
  lines = [];
  process.on("unhandledRejection", recordRejection);
  const write = process.stdout.write.bind(process.stdout);
  vi.spyOn(process.stdout, "write").mockImplementation(((
    chunk: string | Uint8Array,
    ...rest: unknown[]
  ) => {
    if (typeof chunk === "string" && chunk.startsWith('{"event":"bridge.'))
      lines.push(chunk);
    else return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    return true;
  }) as typeof process.stdout.write);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.off("unhandledRejection", recordRejection);
  for (const server of servers.splice(0)) server.close();
});

const start = async (
  contentRegistry?: Phase5ContentRegistry,
  streamHub?: StreamHub,
) => {
  const server = createStfBridgeServer(
    {
      status: new BridgeStatus({
        adb: { host: "127.0.0.1", port: 1 },
        probe: async () => undefined,
      }),
      serviceKey: KEY,
      inventory: {} as DeviceInventory,
      // Only what the content route reads; the rest of phase 4 is unused.
      phase4: {
        platform: {},
        allowedOrigins: [],
        allowedHosts: [],
        adbHost: "127.0.0.1",
        adbPort: 1,
        apkMaxBytes: 1024,
        fileMaxBytes: 1024 * 1024,
      } as never,
    },
    undefined,
    contentRegistry,
    streamHub,
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
};

/** Raw GET: status, the bytes that arrived, and whether it was cut short. */
const get = (
  port: number,
  path: string,
  headers: Record<string, string> = {},
) =>
  new Promise<{ status: number; bytes: number; aborted: boolean }>(
    (resolve) => {
      const request = httpRequest(
        { host: "127.0.0.1", port, path, headers },
        (response) => {
          let bytes = 0;
          let aborted = false;
          response.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
          });
          response.on("aborted", () => {
            aborted = true;
          });
          response.on("error", () => {
            aborted = true;
          });
          response.on("close", () =>
            resolve({ status: response.statusCode ?? 0, bytes, aborted }),
          );
        },
      );
      request.on("error", () =>
        resolve({ status: 0, bytes: 0, aborted: true }),
      );
      request.end();
    },
  );

const health = (port: number) =>
  get(port, "/health", { authorization: `Bearer ${KEY}` });

describe("a response that fails after its headers went out", () => {
  it.each([
    [
      "the control channel's content door",
      (ref: string, token: string) =>
        `/bridge/v1/control/${SESSION}/content/${ref}?token=${token}`,
      "bridge.content.download-aborted",
    ],
    [
      "the service door",
      (ref: string, token: string) =>
        `/bridge/v1/service/content/${ref}?token=${token}`,
      "bridge.service.response-aborted",
    ],
  ])(
    "cuts a download through %s whose file vanished, logs it, and keeps serving",
    async (_door, path, event) => {
      const directory = mkdtempSync(join(tmpdir(), "sr-t37-guard-"));
      const registry = new Phase5ContentRegistry(directory);
      const stored = await registry.putBuffer({
        grant: { controlSessionId: SESSION } as never,
        kind: "logcat",
        capability: "logcat.export",
        fileName: "logcat.txt",
        contentType: "text/plain",
        bytes: Buffer.alloc(64 * 1024, 1),
        maxBytes: 1024 * 1024,
      });
      // The record still exists; its bytes do not. The stream fails on
      // open, which is after the handler has written the 200.
      rmSync(join(directory, stored.ref), { force: true });
      const port = await start(registry);

      const download = await get(port, path(stored.ref, stored.token));
      // Cut short, never answered a second time: the 200 had not been
      // flushed yet, so the client sees the connection drop.
      expect(download.aborted).toBe(true);
      expect(download.bytes).toBeLessThan(64 * 1024);

      await expect(health(port)).resolves.toMatchObject({ status: 200 });
      await new Promise((resolve) => setImmediate(resolve));
      expect(rejections).toEqual([]);
      expect(
        lines.map((line) => JSON.parse(line) as Record<string, unknown>),
      ).toContainEqual(
        expect.objectContaining({ event, headersSent: true, code: "ENOENT" }),
      );
      // The token never reaches the log.
      expect(lines.join("")).not.toContain(stored.token);
      rmSync(directory, { recursive: true, force: true });
    },
  );

  it("destroys the response from the server's own catch instead of writing a 500", async () => {
    const throwing = {
      handleHttp: async (
        request: import("node:http").IncomingMessage,
        response: import("node:http").ServerResponse,
      ) => {
        if (!request.url?.startsWith("/bridge/v1/stream/")) return false;
        response.writeHead(200, { "content-length": "10" });
        response.write("hello");
        throw Object.assign(new Error("stream broke"), {
          code: "ERR_STREAM_PREMATURE_CLOSE",
        });
      },
    } as unknown as StreamHub;
    const port = await start(undefined, throwing);

    const broken = await get(port, `/bridge/v1/stream/x?token=secret-token`);
    expect(broken).toMatchObject({ status: 200, bytes: 5 });
    await expect(health(port)).resolves.toMatchObject({ status: 200 });

    await new Promise((resolve) => setImmediate(resolve));
    expect(rejections).toEqual([]);
    expect(
      lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    ).toContainEqual({
      event: "bridge.http.error-after-headers",
      method: "GET",
      path: "/bridge/v1/stream/x",
      headersSent: true,
      code: "ERR_STREAM_PREMATURE_CLOSE",
      message: "stream broke",
    });
    expect(lines.join("")).not.toContain("secret-token");
  });
});
