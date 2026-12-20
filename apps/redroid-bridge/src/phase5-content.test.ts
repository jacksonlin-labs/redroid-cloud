import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import {
  androidFileType,
  canonicalAndroidPath,
  contentDownloadPath,
  handlePhase5Content,
  Phase5ContentRegistry,
} from "./phase5-content.js";
import type { PlatformTicketClient } from "./platform-client.js";

const directories: string[] = [];
const directory = () => {
  const value = mkdtempSync(join(tmpdir(), "redroid-phase5-content-"));
  directories.push(value);
  return value;
};
const grant = (
  overrides: Partial<Phase4TicketGrant> = {},
): Phase4TicketGrant => ({
  protocol: "redroid-control-v1",
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "instance-a",
  serial: "redroid-a",
  capabilities: ["files.download", "logcat", "screenshot"],
  expiresAt: "2026-08-12T12:00:00.000Z",
  correlationId: "correlation-a",
  ...overrides,
});

afterEach(() => {
  for (const value of directories.splice(0))
    rmSync(value, { recursive: true, force: true });
});

describe("Phase 5 file path boundary", () => {
  it("canonicalizes only the declared Android root", () => {
    expect(
      canonicalAndroidPath("/storage/emulated/0/Download/report.txt"),
    ).toBe("/storage/emulated/0/Download/report.txt");
    expect(() =>
      canonicalAndroidPath("/storage/emulated/0/../data/local.prop"),
    ).toThrow("path traversal");
    expect(() => canonicalAndroidPath("/data/local/tmp/file")).toThrow(
      "path outside allowlist",
    );
    expect(() =>
      canonicalAndroidPath("/storage/emulated/0/file\nInjected: x"),
    ).toThrow("invalid path");
  });

  it("classifies POSIX numeric and string modes and never treats symlinks as regular files", () => {
    expect(androidFileType({ mode: 0o100640 })).toBe("file");
    expect(androidFileType({ mode: 0o040750 })).toBe("directory");
    expect(androidFileType({ mode: 0o120777 })).toBe("symlink");
    expect(androidFileType({ mode: "lrwxrwxrwx" })).toBe("symlink");
    expect(androidFileType({ mode: "-rw-r-----" })).toBe("file");
    expect(androidFileType({ type: "socket" })).toBe("other");
  });
});

describe("Phase 5 content registry", () => {
  it("binds opaque content to session, user, instance, serial and capability", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant(),
      kind: "file",
      capability: "files.download",
      fileName: "report.txt",
      contentType: "text/plain",
      bytes: Buffer.from("secret-content"),
      maxBytes: 1024,
    });
    expect(registry.get(stored.ref, grant()).size).toBe(14);
    expect(() =>
      registry.get(stored.ref, grant({ serial: "redroid-b" })),
    ).toThrow("target mismatch");
    expect(() =>
      registry.get(stored.ref, grant({ capabilities: ["files.list"] })),
    ).toThrow("target mismatch");
  });

  it("lets the owner read stored content without the original capability", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant({ capabilities: ["files.upload"] }),
      kind: "file",
      capability: "files.upload",
      fileName: "app.apk",
      contentType: "application/vnd.android.package-archive",
      bytes: Buffer.from("apk"),
      maxBytes: 1024,
    });
    expect(
      registry.getOwned(stored.ref, grant({ capabilities: ["apps.install"] }))
        .size,
    ).toBe(3);
    expect(() =>
      registry.getOwned(stored.ref, grant({ serial: "redroid-b" })),
    ).toThrow("target mismatch");
  });

  it("keeps screenshots visible to the same user and device across control sessions", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant(),
      kind: "screenshot",
      capability: "screenshot.download",
      fileName: "shot.png",
      contentType: "image/png",
      bytes: Buffer.from("png"),
      maxBytes: 1024,
    });
    const reconnected = grant({
      controlSessionId: "44444444-4444-4444-8444-444444444444",
      capabilities: ["screenshot.download"],
    });
    expect(registry.list(reconnected, "screenshot")).toHaveLength(1);
    expect(registry.get(stored.ref, reconnected).size).toBe(3);

    // A different user, or the same user on another device, still sees none.
    for (const stranger of [
      grant({
        userId: "55555555-5555-4555-8555-555555555555",
        capabilities: ["screenshot.download"],
      }),
      grant({ serial: "redroid-b", capabilities: ["screenshot.download"] }),
      grant({
        instanceId: "instance-b",
        capabilities: ["screenshot.download"],
      }),
    ]) {
      expect(registry.list(stranger, "screenshot")).toHaveLength(0);
      expect(() => registry.get(stored.ref, stranger)).toThrow(
        "target mismatch",
      );
    }
  });

  it("keeps transient transfers pinned to the control session that made them", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant(),
      kind: "file",
      capability: "files.download",
      fileName: "report.txt",
      contentType: "text/plain",
      bytes: Buffer.from("secret-content"),
      maxBytes: 1024,
    });
    const reconnected = grant({
      controlSessionId: "44444444-4444-4444-8444-444444444444",
    });
    expect(registry.list(reconnected, "file")).toHaveLength(0);
    expect(() => registry.get(stored.ref, reconnected)).toThrow(
      "target mismatch",
    );
  });

  it("rejects header injection, enforces size and invalidates all content on restart", async () => {
    const path = directory();
    const first = new Phase5ContentRegistry(path);
    await expect(
      first.putBuffer({
        grant: grant(),
        kind: "file",
        capability: "files.download",
        fileName: "bad\r\nX-Test: value",
        contentType: "text/plain",
        bytes: Buffer.from("x"),
        maxBytes: 10,
      }),
    ).rejects.toMatchObject({ code: "HEADER_INJECTION_REJECTED" });
    await expect(
      first.putBuffer({
        grant: grant(),
        kind: "file",
        capability: "files.download",
        fileName: "large.bin",
        contentType: "application/octet-stream",
        bytes: Buffer.alloc(11),
        maxBytes: 10,
      }),
    ).rejects.toMatchObject({ code: "CONTENT_TOO_LARGE" });
    const stored = await first.putBuffer({
      grant: grant({ capabilities: ["screenshot.download"] }),
      kind: "screenshot",
      capability: "screenshot.download",
      fileName: "screen.jpg",
      contentType: "image/jpeg",
      bytes: Buffer.from("jpg"),
      maxBytes: 10,
    });
    expect(
      existsSync(
        first.get(stored.ref, grant({ capabilities: ["screenshot.download"] }))
          .path,
      ),
    ).toBe(true);
    const recovered = new Phase5ContentRegistry(path);
    expect(() => recovered.get(stored.ref, grant())).toThrow("content expired");
  });

  it("enforces the per-session screenshot list limit", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const screenshotGrant = grant({ capabilities: ["screenshot.download"] });
    for (const name of ["one.jpg", "two.jpg", "three.jpg"])
      await registry.putBuffer({
        grant: screenshotGrant,
        kind: "screenshot",
        capability: "screenshot.download",
        fileName: name,
        contentType: "image/jpeg",
        bytes: Buffer.from(name),
        maxBytes: 100,
        maxItems: 2,
      });
    expect(registry.list(screenshotGrant, "screenshot")).toHaveLength(2);
  });
});

const DOWNLOAD_ORIGIN = "https://console.example.invalid";
const DOWNLOAD_HOST = "console.example.invalid";
const DOWNLOAD_SESSION = "11111111-1111-4111-8111-111111111111";
const DOWNLOAD_REF = "44444444-4444-4444-8444-444444444444";

/**
 * Drives the download route's request gate. The ticket is deliberately never
 * valid: a request that gets as far as `CONTROL_TICKET_INVALID` is one the
 * origin gate let through, which is exactly what these cases assert.
 */
const download = async (headers: Record<string, string>) => {
  let status = 0;
  let body = "";
  const response = {
    writeHead(value: number) {
      status = value;
      return this;
    },
    end(payload: string) {
      body = payload;
    },
  } as unknown as ServerResponse;
  const request = {
    method: "GET",
    url: `/bridge/v1/control/${DOWNLOAD_SESSION}/content/${DOWNLOAD_REF}`,
    headers: { host: DOWNLOAD_HOST, ...headers },
  } as unknown as IncomingMessage;
  const handled = await handlePhase5Content(request, response, {
    platform: {
      consume: () =>
        Promise.reject(
          Object.assign(new Error("ticket"), {
            code: "CONTROL_TICKET_INVALID",
          }),
        ),
    } as unknown as PlatformTicketClient,
    allowedOrigins: [DOWNLOAD_ORIGIN],
    allowedHosts: [DOWNLOAD_HOST],
    registry: new Phase5ContentRegistry(directory()),
  });
  return {
    handled,
    status,
    code: body ? (JSON.parse(body).error?.code as string) : null,
  };
};

describe("Phase 5 download request gate", () => {
  it("admits the same-origin GET a browser actually sends", async () => {
    // Chrome attaches no Origin to a same-origin GET, and the gateway's
    // `Referrer-Policy: no-referrer` removes the Referer fallback as well.
    // Rejecting that shape broke every screenshot preview, screenshot
    // download, file download and logcat export behind the gateway.
    expect(
      await download({
        "sec-fetch-site": "same-origin",
        cookie: `__Host-redroid_session=${"b".repeat(48)}`,
      }),
    ).toMatchObject({ status: 401, code: "CONTROL_TICKET_INVALID" });
  });

  it("still admits a request that does carry an allowed origin or referer", async () => {
    const cases: Record<string, string>[] = [
      { origin: DOWNLOAD_ORIGIN },
      { referer: `${DOWNLOAD_ORIGIN}/cloud/workspace/${DOWNLOAD_SESSION}` },
    ];
    for (const headers of cases)
      expect(
        await download({
          ...headers,
          cookie: `__Host-redroid_session=${"b".repeat(48)}`,
        }),
      ).toMatchObject({ status: 401, code: "CONTROL_TICKET_INVALID" });
  });

  it("refuses a cross-site caller, a foreign origin, a foreign host and a request that proves nothing", async () => {
    const cases: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "none" },
      { origin: "https://attacker.example.invalid" },
      { referer: "https://attacker.example.invalid/page" },
      { "sec-fetch-site": "same-origin", host: "attacker.example.invalid" },
      // No origin, no referer, no fetch metadata: nothing vouches for it.
      {},
    ];
    for (const headers of cases)
      expect(await download(headers)).toMatchObject({
        status: 403,
        code: "ORIGIN_NOT_ALLOWED",
      });
  });
});

const SERVICE_KEY = "k".repeat(48);
const SESSION_TOKEN = "b".repeat(48);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);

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

const serviceGrant = (
  overrides: Partial<Phase4TicketGrant> = {},
): Phase4TicketGrant =>
  grant({
    serial: "127.0.0.1:56001",
    capabilities: ["screenshot", "screenshot.download", "files.download"],
    ...overrides,
  });

describe("Phase 5 self-authenticating download URL", () => {
  it("mints a token with the content and serves it with neither Referer nor Origin", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant(),
      kind: "file",
      capability: "files.download",
      fileName: "report.bin",
      contentType: "application/octet-stream",
      bytes: Buffer.from("five-megabyte-stand-in"),
      maxBytes: 1024,
    });
    expect(stored.token).toMatch(/^[A-Za-z0-9_-]{32,}$/);

    const response = new CollectingResponse();
    const handled = await handlePhase5Content(
      {
        method: "GET",
        url: contentDownloadPath(DOWNLOAD_SESSION, stored.ref, stored.token),
        headers: { host: DOWNLOAD_HOST },
      } as IncomingMessage,
      response as unknown as ServerResponse,
      {
        platform: {
          consume: () => {
            throw new Error("token downloads must not spend a ticket");
          },
        } as unknown as PlatformTicketClient,
        allowedOrigins: [DOWNLOAD_ORIGIN],
        allowedHosts: [DOWNLOAD_HOST],
        registry,
      },
    );

    expect(handled).toBe(true);
    expect(response.status).toBe(200);
    expect(response.body().toString("utf8")).toBe("five-megabyte-stand-in");
    expect(String(response.headers["content-disposition"])).toContain(
      "report.bin",
    );
  });

  it("rejects a forged token instead of falling through to the browser door", async () => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant(),
      kind: "file",
      capability: "files.download",
      fileName: "report.bin",
      contentType: "application/octet-stream",
      bytes: Buffer.from("secret"),
      maxBytes: 1024,
    });
    const response = new CollectingResponse();
    await handlePhase5Content(
      {
        method: "GET",
        url: contentDownloadPath(DOWNLOAD_SESSION, stored.ref, "x".repeat(43)),
        headers: { host: DOWNLOAD_HOST },
      } as IncomingMessage,
      response as unknown as ServerResponse,
      {
        platform: {
          consume: () => {
            throw new Error("forged token must not become a browser GET");
          },
        } as unknown as PlatformTicketClient,
        allowedOrigins: [DOWNLOAD_ORIGIN],
        allowedHosts: [DOWNLOAD_HOST],
        registry,
      },
    );
    expect(response.status).toBe(401);
    expect(response.json().error).toMatchObject({
      code: "CONTROL_TICKET_INVALID",
    });
  });
});

describe("Phase 5 service-key screenshot capture", () => {
  const capture = async (
    overrides: {
      headers?: Record<string, string>;
      consume?: () => Promise<Phase4TicketGrant>;
      capture?: () => Promise<Buffer>;
      audit?: ReturnType<typeof vi.fn>;
      registry?: Phase5ContentRegistry;
    } = {},
  ) => {
    const request = Object.assign(Readable.from([]), {
      method: "POST",
      url: `/bridge/v1/control/${DOWNLOAD_SESSION}/screenshot`,
      headers: {
        "x-redroid-bridge-key": SERVICE_KEY,
        "x-redroid-session": SESSION_TOKEN,
        authorization: "Redroid-Ticket opaque-ticket",
        host: DOWNLOAD_HOST,
        ...overrides.headers,
      },
    }) as unknown as IncomingMessage;
    const response = new CollectingResponse();
    const audit = overrides.audit ?? vi.fn().mockResolvedValue(undefined);
    const registry =
      overrides.registry ?? new Phase5ContentRegistry(directory());
    const handled = await handlePhase5Content(
      request,
      response as unknown as ServerResponse,
      {
        platform: {
          consume: overrides.consume ?? (() => Promise.resolve(serviceGrant())),
          audit,
        } as unknown as PlatformTicketClient,
        allowedOrigins: [DOWNLOAD_ORIGIN],
        allowedHosts: [DOWNLOAD_HOST],
        registry,
        serviceKey: SERVICE_KEY,
        capture: overrides.capture ?? (async () => PNG),
      },
    );
    return { handled, response, registry, audit };
  };

  it("stores the capture and returns a download URL that works without Referer", async () => {
    const { handled, response, registry, audit } = await capture();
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
        `^/bridge/v1/control/${DOWNLOAD_SESSION}/content/${payload.id}\\?token=[A-Za-z0-9_-]{32,}$`,
      ),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "stf.control.screenshot-capture",
        result: "succeeded",
      }),
    );

    const download = new CollectingResponse();
    await handlePhase5Content(
      {
        method: "GET",
        url: payload.downloadUrl,
        headers: { host: DOWNLOAD_HOST },
      } as IncomingMessage,
      download as unknown as ServerResponse,
      {
        platform: {
          consume: () => {
            throw new Error("returned URL must carry its own credential");
          },
        } as unknown as PlatformTicketClient,
        allowedOrigins: [DOWNLOAD_ORIGIN],
        allowedHosts: [DOWNLOAD_HOST],
        registry,
      },
    );
    expect(download.status).toBe(200);
    expect(download.body().equals(PNG)).toBe(true);
  });

  it("refuses a missing or wrong service key without trying the browser door", async () => {
    const consume = vi.fn();
    const missing = await capture({
      headers: { "x-redroid-bridge-key": "" },
      consume,
    });
    expect(missing.response.status).toBe(403);
    expect(consume).not.toHaveBeenCalled();

    const forged = await capture({
      headers: { "x-redroid-bridge-key": "w".repeat(48) },
      consume,
    });
    expect(forged.response.status).toBe(403);
    expect(forged.response.json().error).toMatchObject({
      code: "CONTROL_TICKET_INVALID",
    });
    expect(consume).not.toHaveBeenCalled();
  });

  it("refuses a ticket that cannot take screenshots and an empty capture", async () => {
    const noCapability = await capture({
      consume: () =>
        Promise.resolve(serviceGrant({ capabilities: ["files.download"] })),
    });
    expect(noCapability.response.status).toBe(403);
    expect(noCapability.response.json().error).toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });

    const empty = await capture({
      capture: async () => Buffer.alloc(0),
    });
    expect(empty.response.status).toBe(502);
    expect(empty.response.json().error).toMatchObject({
      code: "STF_COMMAND_FAILED",
    });
  });
});

describe("Phase 5 service-key content store", () => {
  const store = async (
    overrides: {
      headers?: Record<string, string>;
      body?: string;
      consume?: () => Promise<Phase4TicketGrant>;
    } = {},
  ) => {
    const payload = overrides.body ?? "apk-bytes";
    const request = Object.assign(Readable.from([Buffer.from(payload)]), {
      method: "POST",
      url: `/bridge/v1/control/${DOWNLOAD_SESSION}/content`,
      headers: {
        "content-type": "application/vnd.android.package-archive",
        "content-length": String(Buffer.byteLength(payload)),
        "x-file-name": encodeURIComponent("app.apk"),
        "x-redroid-bridge-key": SERVICE_KEY,
        "x-redroid-session": SESSION_TOKEN,
        authorization: "Redroid-Ticket opaque-ticket",
        host: DOWNLOAD_HOST,
        ...overrides.headers,
      },
    }) as unknown as IncomingMessage;
    const response = new CollectingResponse();
    const audit = vi.fn().mockResolvedValue(undefined);
    const registry = new Phase5ContentRegistry(directory());
    const handled = await handlePhase5Content(
      request,
      response as unknown as ServerResponse,
      {
        platform: {
          consume:
            overrides.consume ??
            (() =>
              Promise.resolve(
                serviceGrant({ capabilities: ["files.upload"] }),
              )),
          audit,
        } as unknown as PlatformTicketClient,
        allowedOrigins: [DOWNLOAD_ORIGIN],
        allowedHosts: [DOWNLOAD_HOST],
        registry,
        serviceKey: SERVICE_KEY,
      },
    );
    return { handled, response, registry, audit };
  };

  it("stores the body and returns a download URL that carries its own token", async () => {
    const { handled, response, audit } = await store();
    expect(handled).toBe(true);
    expect(response.status).toBe(201);
    const payload = response.json().data as {
      id: string;
      downloadUrl: string;
      size: number;
    };
    expect(payload.size).toBe(9);
    expect(payload.downloadUrl).toMatch(
      new RegExp(
        `^/bridge/v1/control/${DOWNLOAD_SESSION}/content/${payload.id}\\?token=[A-Za-z0-9_-]{32,}$`,
      ),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "stf.control.file-store",
        result: "succeeded",
      }),
    );
  });

  it("refuses a browser Origin instead of trying that door", async () => {
    const consume = vi.fn();
    const { response } = await store({
      headers: {
        "x-redroid-bridge-key": "",
        origin: DOWNLOAD_ORIGIN,
      },
      consume,
    });
    expect(response.status).toBe(403);
    expect(response.json().error).toMatchObject({
      code: "ORIGIN_NOT_ALLOWED",
    });
    expect(consume).not.toHaveBeenCalled();
  });

  it("refuses a ticket that cannot upload or install", async () => {
    const { response } = await store({
      consume: () =>
        Promise.resolve(serviceGrant({ capabilities: ["files.download"] })),
    });
    expect(response.status).toBe(403);
    expect(response.json().error).toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
  });
});

describe("/sdcard alias", () => {
  it("maps /sdcard to the primary shared storage and still rejects escapes", () => {
    expect(canonicalAndroidPath("/sdcard")).toBe("/storage/emulated/0");
    expect(canonicalAndroidPath("/sdcard/Download/a.bin")).toBe(
      "/storage/emulated/0/Download/a.bin",
    );
    expect(canonicalAndroidPath("/sdcard//Download/./a.bin")).toBe(
      "/storage/emulated/0/Download/a.bin",
    );
    for (const escape of ["/sdcard/../data/local.prop", "/sdcard/.."])
      expect(() => canonicalAndroidPath(escape)).toThrow(
        expect.objectContaining({ code: "PATH_TRAVERSAL_REJECTED" }),
      );
    // Only the exact /sdcard prefix is an alias.
    expect(() => canonicalAndroidPath("/sdcardx/a.bin")).toThrow(
      expect.objectContaining({ code: "PATH_TRAVERSAL_REJECTED" }),
    );
    expect(() => canonicalAndroidPath("/data/local/tmp/a")).toThrow(
      expect.objectContaining({ code: "PATH_TRAVERSAL_REJECTED" }),
    );
  });
});
