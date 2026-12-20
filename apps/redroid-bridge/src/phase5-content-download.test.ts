import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import { Phase5ContentRegistry } from "./phase5-content.js";

const grant = {
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  userId: "33333333-3333-4333-8333-333333333333",
  instanceId: "ins-1",
  serial: "127.0.0.1:56000",
  capabilities: ["files.download"],
} as unknown as Phase4TicketGrant;

let server: Server | null = null;
let dir = "";
afterEach(async () => {
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve(),
  );
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** STF storage's answer shape: Content-Length and Connection: close. */
const storage = async (
  status: number,
  body: Buffer,
  extra: Record<string, string> = {},
) => {
  server = createServer((_request, response) => {
    response.writeHead(status, {
      "content-length": body.length,
      connection: "close",
      ...extra,
    });
    response.end(body);
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  dir = mkdtempSync(join(tmpdir(), "sr-t1-fix-1-"));
  return {
    registry: new Phase5ContentRegistry(dir),
    url: new URL(`http://127.0.0.1:${address.port}/s/blob/id/file.bin`),
  };
};
const put = (
  registry: Phase5ContentRegistry,
  url: URL,
  maxBytes = 512 * 1024 * 1024,
) =>
  registry.putUrl({
    grant,
    kind: "file",
    capability: "files.download",
    fileName: "file.bin",
    contentType: "application/octet-stream",
    url,
    maxBytes,
  });

describe("putUrl downloads from STF storage", () => {
  it("stores bodies around the size that crashed Node 22's fetch, byte for byte", async () => {
    for (const size of [70_000, 300_000, 3_000_000]) {
      const body = Buffer.from(
        Array.from({ length: size }, (_, index) => index % 251),
      );
      const { registry, url } = await storage(200, body);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const stored = await put(registry, url);
        expect(stored.size).toBe(size);
        const record = registry.get(stored.ref, grant) as unknown as {
          path: string;
        };
        expect(readFileSync(record.path).equals(body)).toBe(true);
      }
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = null;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a failed answer, a redirect, and a declared size over the bound", async () => {
    const failed = await storage(404, Buffer.from("missing"));
    await expect(put(failed.registry, failed.url)).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
    });
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const redirect = await storage(302, Buffer.alloc(0), {
      location: "http://example.com/",
    });
    await expect(put(redirect.registry, redirect.url)).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
    });
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const big = await storage(200, Buffer.alloc(2048));
    await expect(put(big.registry, big.url, 1024)).rejects.toMatchObject({
      code: "CONTENT_TOO_LARGE",
    });
  });
});
