import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import { handlePhase4Upload, Phase4UploadRegistry } from "./phase4-upload.js";
import { PlatformTicketClient } from "./platform-client.js";

const SESSION = "11111111-1111-4111-8111-111111111111";
const TOKEN = "m".repeat(43);
const grant = {
  protocol: "redroid-control-v1",
  controlSessionId: SESSION,
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "instance-a",
  serial: "127.0.0.1:56001",
  capabilities: ["apps.install"],
  expiresAt: "2030-01-01T00:00:00.000Z",
  correlationId: "correlation-a",
};
// The APK never leaves this host: any outbound fetch fails the test.
const stfCalls: string[] = [];
const platform = new PlatformTicketClient({
  baseUrl: "https://platform.test",
  serviceKey: "service-key",
  fetch: (async () =>
    Response.json({ data: grant }, { status: 200 })) as typeof fetch,
});

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
  stfCalls.length = 0;
});

const upload = async (body: Buffer, fileName = "fixture.apk") => {
  dir = mkdtempSync(join(tmpdir(), "sr-t11-upload-"));
  const registry = new Phase4UploadRegistry(dir);
  const request = Object.assign(Readable.from([body]), {
    method: "POST",
    url: `/bridge/v1/control/${SESSION}/apk?ticket=opaque-ticket`,
    headers: {
      host: "platform.test",
      authorization: `Bearer ${TOKEN}`,
      "content-length": String(body.length),
      "content-type": "application/vnd.android.package-archive",
      "x-file-name": fileName,
    },
  }) as unknown as IncomingMessage;
  const recorded: Array<{ status: number; body: Record<string, unknown> }> = [];
  const sink = {
    writeHead(status: number) {
      recorded.push({ status, body: {} });
      return sink;
    },
    end(payload?: string) {
      const last = recorded.at(-1);
      if (last && payload) last.body = JSON.parse(payload);
    },
  } as unknown as ServerResponse;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    stfCalls.push(String(input));
    return Response.json({}, { status: 500 });
  }) as typeof fetch;
  try {
    await handlePhase4Upload(request, sink, {
      platform,
      allowedOrigins: [],
      allowedHosts: [],
      registry,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return { registry, response: recorded[0] };
};

describe("APK upload with the native commands backend", () => {
  it("keeps the APK on this host and reads its package without STF", async () => {
    const apk = readFileSync(
      new URL("../fixtures/apk/manifest-deflate.apk", import.meta.url),
    );
    const { registry, response } = await upload(apk);
    expect(response?.status).toBe(201);
    const { uploadRef } = response?.body.data as { uploadRef: string };
    expect(stfCalls).toEqual([]);
    const stored = registry.apkPath(uploadRef);
    expect(readFileSync(stored)).toEqual(apk);
    expect(registry.list(grant as never)).toEqual([
      expect.objectContaining({
        uploadRef,
        state: "uploaded",
        size: apk.length,
      }),
    ]);
    const record = registry.begin(uploadRef, grant as never);
    expect(record.manifest).toEqual({
      package: "cloud.redroid.fixture",
      application: { launcherActivities: [] },
    });
    expect(record.localPath).toBe(stored);
  });

  it("refuses a file that is not an APK and leaves nothing behind", async () => {
    const { registry, response } = await upload(
      Buffer.from("PK\u0003\u0004 definitely not"),
    );
    expect(response?.status).toBe(502);
    expect(response?.body).toMatchObject({
      error: { code: "STF_COMMAND_FAILED" },
    });
    expect(readdirSync(registry.apkDirectory)).toEqual([]);
    expect(stfCalls).toEqual([]);
  });

  it("drops an orphaned APK when the registry restarts", async () => {
    const apk = readFileSync(
      new URL("../fixtures/apk/manifest-stored.apk", import.meta.url),
    );
    const { registry, response } = await upload(apk);
    const { uploadRef } = response?.body.data as { uploadRef: string };
    registry.releaseApk(uploadRef);
    expect(existsSync(registry.apkPath(uploadRef))).toBe(false);
    const again = new Phase4UploadRegistry(dir);
    expect(readdirSync(again.apkDirectory)).toEqual([]);
  });
});
