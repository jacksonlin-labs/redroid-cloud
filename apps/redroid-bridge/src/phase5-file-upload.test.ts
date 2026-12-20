import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import type { AdbSyncPullOptions, AdbSyncPushOptions } from "./adb-sync.js";
import {
  handlePhase5FileUpload,
  Phase5FileUploadGate,
  uploadFileName,
} from "./phase5-file-upload.js";
import { Phase5ContentRegistry } from "./phase5-content.js";
import type { PlatformTicketClient } from "./platform-client.js";

const ORIGIN = "https://console.example.invalid";
const HOST = "bridge.example.invalid";
const SESSION = "11111111-1111-4111-8111-111111111111";
const SERVICE_KEY = "k".repeat(48);
const directories: string[] = [];
const directory = () => {
  const value = mkdtempSync(join(tmpdir(), "redroid-phase5-upload-"));
  directories.push(value);
  return value;
};

afterEach(() => {
  for (const value of directories.splice(0))
    rmSync(value, { recursive: true, force: true });
});

const grant = (
  overrides: Partial<Phase4TicketGrant> = {},
): Phase4TicketGrant => ({
  protocol: "redroid-control-v1",
  controlSessionId: SESSION,
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "instance-a",
  serial: "127.0.0.1:56001",
  capabilities: ["files.upload"],
  expiresAt: "2026-08-11T12:00:00.000Z",
  correlationId: "correlation-a",
  ...overrides,
});

type Recorded = { status: number; body: Record<string, unknown> };

const responder = () => {
  const recorded: Recorded[] = [];
  let status = 0;
  const response = {
    writeHead(value: number) {
      status = value;
      return this;
    },
    end(payload: string) {
      recorded.push({ status, body: JSON.parse(payload) });
    },
  } as unknown as ServerResponse;
  return { response, recorded };
};

const upload = async (
  overrides: {
    headers?: Record<string, string>;
    body?: string;
    consume?: () => Promise<Phase4TicketGrant>;
    push?: (options: AdbSyncPushOptions) => Promise<{ bytes: number }>;
    gate?: Phase5FileUploadGate;
    audit?: ReturnType<typeof vi.fn>;
    serviceKey?: string;
  } = {},
) => {
  const payload = overrides.body ?? "report body";
  const request = Object.assign(Readable.from([Buffer.from(payload)]), {
    method: "POST",
    url: `/bridge/v1/control/${SESSION}/file`,
    headers: {
      origin: ORIGIN,
      host: HOST,
      cookie: `__Host-redroid_session=${"b".repeat(48)}`,
      "content-length": String(Buffer.byteLength(payload)),
      "x-target-dir": encodeURIComponent("/storage/emulated/0/Download"),
      "x-file-name": encodeURIComponent("report.txt"),
      ...overrides.headers,
    },
  }) as unknown as IncomingMessage;
  const { response, recorded } = responder();
  const audit = overrides.audit ?? vi.fn().mockResolvedValue(undefined);
  const platform = {
    consume: overrides.consume ?? (() => Promise.resolve(grant())),
    audit,
  } as unknown as PlatformTicketClient;
  const pushes: AdbSyncPushOptions[] = [];
  const handled = await handlePhase5FileUpload(request, response, {
    platform,
    allowedOrigins: [ORIGIN],
    allowedHosts: [HOST],
    gate: overrides.gate ?? new Phase5FileUploadGate(),
    adbHost: "127.0.0.1",
    adbPort: 5038,
    serviceKey: overrides.serviceKey ?? SERVICE_KEY,
    push:
      overrides.push ??
      (async (options) => {
        pushes.push(options);
        for await (const chunk of options.source) void chunk;
        return { bytes: Buffer.byteLength(payload) };
      }),
  });
  return { handled, result: recorded[0], pushes, audit };
};

describe("uploadFileName", () => {
  it("accepts a plain file name", () => {
    expect(uploadFileName(" report.txt ")).toBe("report.txt");
  });

  it("refuses anything that is a path rather than a name", () => {
    for (const value of ["../escape", "a/b", ".", "..", "", "a\nb"])
      expect(() => uploadFileName(value)).toThrow();
  });
});

describe("handlePhase5FileUpload", () => {
  it("ignores requests that are not the upload route", async () => {
    const { response } = responder();
    expect(
      await handlePhase5FileUpload(
        { method: "GET", url: "/health", headers: {} } as IncomingMessage,
        response,
        {
          platform: {} as PlatformTicketClient,
          allowedOrigins: [ORIGIN],
          allowedHosts: [HOST],
          gate: new Phase5FileUploadGate(),
          adbHost: "127.0.0.1",
          adbPort: 5038,
        },
      ),
    ).toBe(false);
  });

  it("pushes the body to the requested path and audits the transfer", async () => {
    const { result, pushes, audit } = await upload();

    expect(result?.status).toBe(201);
    expect(result?.body).toEqual({
      data: {
        path: "/storage/emulated/0/Download/report.txt",
        size: 11,
        state: "uploaded",
      },
    });
    expect(pushes[0]).toMatchObject({
      serial: "127.0.0.1:56001",
      remotePath: "/storage/emulated/0/Download/report.txt",
      host: "127.0.0.1",
      port: 5038,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "stf.control.file-upload",
        result: "succeeded",
      }),
    );
  });

  it("rejects an untrusted origin before the ticket is spent", async () => {
    const consume = vi.fn();
    const { result } = await upload({
      headers: { origin: "https://evil.example.invalid" },
      consume,
    });

    expect(result?.status).toBe(403);
    expect(consume).not.toHaveBeenCalled();
  });

  it("refuses a target outside the allowed root", async () => {
    const { result, pushes } = await upload({
      headers: { "x-target-dir": encodeURIComponent("/data/local/tmp") },
    });

    expect(result?.status).toBe(400);
    expect(result?.body).toMatchObject({
      error: { code: "PATH_TRAVERSAL_REJECTED" },
    });
    expect(pushes).toEqual([]);
  });

  it("refuses a file name that would climb out of the directory", async () => {
    const { result } = await upload({
      headers: { "x-file-name": encodeURIComponent("../../escape.txt") },
    });

    expect(result?.status).toBe(400);
    expect(result?.body).toMatchObject({ error: { code: "PATH_INVALID" } });
  });

  it("refuses a ticket that does not carry the upload capability", async () => {
    const audit = vi.fn().mockResolvedValue(undefined);
    const { result } = await upload({
      consume: () => Promise.resolve(grant({ capabilities: ["files.list"] })),
      audit,
    });

    expect(result?.status).toBe(403);
    expect(result?.body).toMatchObject({
      error: { code: "CAPABILITY_UNSUPPORTED" },
    });
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ result: "failed" }),
    );
  });

  it("rejects a body longer than the declared length", async () => {
    const { result } = await upload({
      headers: { "content-length": "4" },
    });

    expect(result?.status).toBe(413);
    expect(result?.body).toMatchObject({
      error: { code: "MESSAGE_TOO_LARGE" },
    });
  });

  it("rejects a body shorter than the declared length", async () => {
    const { result } = await upload({
      headers: { "content-length": "99" },
    });

    expect(result?.body).toMatchObject({
      error: { code: "TRANSFER_CANCELED" },
    });
  });

  it("allows one push per control session at a time", async () => {
    const gate = new Phase5FileUploadGate();
    let release = () => {};
    const blocked = upload({
      gate,
      push: () =>
        new Promise((resolve) => {
          release = () => resolve({ bytes: 11 });
        }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await upload({ gate });
    release();
    await blocked;

    expect(second.result?.status).toBe(429);
    expect(second.result?.body).toMatchObject({
      error: { code: "BACKPRESSURE_LIMIT" },
    });
  });

  it("frees the session slot once the push finishes", async () => {
    const gate = new Phase5FileUploadGate();
    await upload({ gate });
    const second = await upload({ gate });

    expect(second.result?.status).toBe(201);
  });
});

describe("handlePhase5FileUpload service door", () => {
  it("lets the platform push without an Origin", async () => {
    const { result, pushes } = await upload({
      headers: {
        origin: "",
        "x-redroid-bridge-key": SERVICE_KEY,
        "x-redroid-session": "b".repeat(48),
        cookie: "",
      },
    });

    expect(result?.status).toBe(201);
    expect(pushes).toHaveLength(1);
  });

  it("refuses a wrong service key instead of trying the browser door", async () => {
    const consume = vi.fn();
    const { result } = await upload({
      headers: {
        origin: "",
        "x-redroid-bridge-key": "w".repeat(48),
        cookie: "",
      },
      consume,
    });

    expect(result?.status).toBe(403);
    expect(result?.body).toMatchObject({
      error: { code: "CONTROL_TICKET_INVALID" },
    });
    expect(consume).not.toHaveBeenCalled();
  });
});

describe("handlePhase5FileUpload pull", () => {
  const pullGrant = (
    overrides: Partial<Phase4TicketGrant> = {},
  ): Phase4TicketGrant =>
    grant({
      capabilities: ["files.download"],
      ...overrides,
    });

  const pull = async (
    overrides: {
      headers?: Record<string, string>;
      body?: string;
      consume?: () => Promise<Phase4TicketGrant>;
      pull?: (options: AdbSyncPullOptions) => Promise<Buffer>;
      audit?: ReturnType<typeof vi.fn>;
    } = {},
  ) => {
    const payload =
      overrides.body ??
      JSON.stringify({ path: "/storage/emulated/0/Download/payload.bin" });
    const request = Object.assign(Readable.from([Buffer.from(payload)]), {
      method: "POST",
      url: `/bridge/v1/control/${SESSION}/file/pull`,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
        "x-redroid-bridge-key": SERVICE_KEY,
        "x-redroid-session": "b".repeat(48),
        authorization: "Redroid-Ticket opaque-ticket",
        host: HOST,
        ...overrides.headers,
      },
    }) as unknown as IncomingMessage;
    const { response, recorded } = responder();
    const audit = overrides.audit ?? vi.fn().mockResolvedValue(undefined);
    const registry = new Phase5ContentRegistry(directory());
    const pulls: AdbSyncPullOptions[] = [];
    const handled = await handlePhase5FileUpload(request, response, {
      platform: {
        consume: overrides.consume ?? (() => Promise.resolve(pullGrant())),
        audit,
      } as unknown as PlatformTicketClient,
      allowedOrigins: [ORIGIN],
      allowedHosts: [HOST],
      gate: new Phase5FileUploadGate(),
      adbHost: "127.0.0.1",
      adbPort: 5038,
      serviceKey: SERVICE_KEY,
      registry,
      pull:
        overrides.pull ??
        (async (options) => {
          pulls.push(options);
          return Buffer.from("pulled-bytes");
        }),
    });
    return { handled, result: recorded[0], pulls, audit, registry };
  };

  it("stores the file and returns a download URL that does not need Referer", async () => {
    const { result, pulls, audit } = await pull();
    expect(result?.status).toBe(201);
    expect(result?.body).toMatchObject({
      data: {
        size: 12,
      },
    });
    expect(
      String(
        (result?.body as { data?: { downloadUrl?: string } }).data?.downloadUrl,
      ),
    ).toMatch(/\/content\/[0-9a-f-]{36}\?token=[A-Za-z0-9_-]{32,}$/);
    expect(pulls[0]).toMatchObject({
      serial: "127.0.0.1:56001",
      remotePath: "/storage/emulated/0/Download/payload.bin",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "stf.control.file-download",
        result: "succeeded",
      }),
    );
  });

  it("rejects a path outside the allowlist before dialing adb", async () => {
    const pullFn = vi.fn();
    const { result } = await pull({
      body: JSON.stringify({ path: "/data/local/tmp/secret" }),
      pull: pullFn,
    });
    expect(result?.status).toBe(400);
    expect(result?.body).toMatchObject({
      error: { code: "PATH_TRAVERSAL_REJECTED" },
    });
    expect(pullFn).not.toHaveBeenCalled();
  });

  it("refuses a ticket that cannot download files", async () => {
    const { result } = await pull({
      consume: () =>
        Promise.resolve(pullGrant({ capabilities: ["files.list"] })),
    });
    expect(result?.status).toBe(403);
    expect(result?.body).toMatchObject({
      error: { code: "CAPABILITY_UNSUPPORTED" },
    });
  });
});

describe("handlePhase5FileUpload push from content", () => {
  const pushFromContent = async (
    overrides: {
      headers?: Record<string, string>;
      body?: string;
      consume?: () => Promise<Phase4TicketGrant>;
      push?: (options: AdbSyncPushOptions) => Promise<{ bytes: number }>;
      storeCapability?: Phase4TicketGrant["capabilities"][number];
    } = {},
  ) => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant({
        capabilities: [overrides.storeCapability ?? "files.upload"],
      }),
      kind: "file",
      capability: overrides.storeCapability ?? "files.upload",
      fileName: "payload.bin",
      contentType: "application/octet-stream",
      bytes: Buffer.from("hello"),
      maxBytes: 1024,
    });
    const payload =
      overrides.body ??
      JSON.stringify({
        contentId: stored.ref,
        path: "/storage/emulated/0/Download/payload.bin",
      });
    const request = Object.assign(Readable.from([Buffer.from(payload)]), {
      method: "POST",
      url: `/bridge/v1/control/${SESSION}/file/push`,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
        "x-redroid-bridge-key": SERVICE_KEY,
        "x-redroid-session": "b".repeat(48),
        authorization: "Redroid-Ticket opaque-ticket",
        host: HOST,
        ...overrides.headers,
      },
    }) as unknown as IncomingMessage;
    const { response, recorded } = responder();
    const audit = vi.fn().mockResolvedValue(undefined);
    const pushes: AdbSyncPushOptions[] = [];
    const handled = await handlePhase5FileUpload(request, response, {
      platform: {
        consume: overrides.consume ?? (() => Promise.resolve(grant())),
        audit,
      } as unknown as PlatformTicketClient,
      allowedOrigins: [ORIGIN],
      allowedHosts: [HOST],
      gate: new Phase5FileUploadGate(),
      adbHost: "127.0.0.1",
      adbPort: 5038,
      serviceKey: SERVICE_KEY,
      registry,
      push:
        overrides.push ??
        (async (options) => {
          pushes.push(options);
          for await (const chunk of options.source) void chunk;
          return { bytes: 5 };
        }),
    });
    return { handled, result: recorded[0], pushes, audit, stored };
  };

  it("pushes previously stored content onto the device", async () => {
    const { result, pushes } = await pushFromContent();
    expect(result?.status).toBe(201);
    expect(result?.body).toMatchObject({
      data: {
        path: "/storage/emulated/0/Download/payload.bin",
        size: 5,
        state: "uploaded",
      },
    });
    expect(pushes[0]).toMatchObject({
      serial: "127.0.0.1:56001",
      remotePath: "/storage/emulated/0/Download/payload.bin",
    });
  });

  it("refuses a ticket that cannot upload files", async () => {
    const { result, pushes } = await pushFromContent({
      consume: () =>
        Promise.resolve(grant({ capabilities: ["files.download"] })),
    });
    expect(result?.status).toBe(403);
    expect(result?.body).toMatchObject({
      error: { code: "CAPABILITY_UNSUPPORTED" },
    });
    expect(pushes).toEqual([]);
  });

  it("rejects a content id that is not a UUID", async () => {
    const { result } = await pushFromContent({
      body: JSON.stringify({
        contentId: "not-a-uuid",
        path: "/storage/emulated/0/Download/payload.bin",
      }),
    });
    expect(result?.status).toBe(400);
    expect(result?.body).toMatchObject({ error: { code: "PATH_INVALID" } });
  });
});

describe("handlePhase5FileUpload app install from content", () => {
  const installFromContent = async (
    overrides: {
      consume?: () => Promise<Phase4TicketGrant>;
      exec?: (input: { serial: string; command: string }) => Promise<Buffer>;
      storeCapability?: Phase4TicketGrant["capabilities"][number];
    } = {},
  ) => {
    const registry = new Phase5ContentRegistry(directory());
    const stored = await registry.putBuffer({
      grant: grant({
        capabilities: [overrides.storeCapability ?? "files.upload"],
      }),
      kind: "file",
      capability: overrides.storeCapability ?? "files.upload",
      fileName: "app.apk",
      contentType: "application/vnd.android.package-archive",
      bytes: Buffer.from("apk-bytes"),
      maxBytes: 1024,
    });
    const payload = JSON.stringify({ contentId: stored.ref });
    const request = Object.assign(Readable.from([Buffer.from(payload)]), {
      method: "POST",
      url: `/bridge/v1/control/${SESSION}/app/install`,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
        "x-redroid-bridge-key": SERVICE_KEY,
        "x-redroid-session": "b".repeat(48),
        authorization: "Redroid-Ticket opaque-ticket",
        host: HOST,
      },
    }) as unknown as IncomingMessage;
    const { response, recorded } = responder();
    const audit = vi.fn().mockResolvedValue(undefined);
    const commands: string[] = [];
    const handled = await handlePhase5FileUpload(request, response, {
      platform: {
        consume:
          overrides.consume ??
          (() => Promise.resolve(grant({ capabilities: ["apps.install"] }))),
        audit,
      } as unknown as PlatformTicketClient,
      allowedOrigins: [ORIGIN],
      allowedHosts: [HOST],
      gate: new Phase5FileUploadGate(),
      adbHost: "127.0.0.1",
      adbPort: 5038,
      serviceKey: SERVICE_KEY,
      registry,
      push: async (options) => {
        for await (const chunk of options.source) void chunk;
        return { bytes: 9 };
      },
      exec:
        overrides.exec ??
        (async ({ command }) => {
          commands.push(command);
          return Buffer.from(command.startsWith("pm ") ? "Success\n" : "");
        }),
    });
    return { handled, result: recorded[0], commands, audit, stored };
  };

  it("pushes the apk to tmp, installs it, and accepts content stored under files.upload", async () => {
    const { result, commands, stored } = await installFromContent();
    expect(result?.status).toBe(201);
    expect(result?.body).toMatchObject({
      data: { state: "installed", output: "Success" },
    });
    expect(commands[0]).toBe(
      `pm install -r /data/local/tmp/redroid-install-${stored.ref}.apk`,
    );
    expect(commands[1]).toContain("rm -f ");
  });

  it("refuses a ticket that cannot install apps", async () => {
    const { result } = await installFromContent({
      consume: () => Promise.resolve(grant({ capabilities: ["files.upload"] })),
    });
    expect(result?.status).toBe(403);
    expect(result?.body).toMatchObject({
      error: { code: "CAPABILITY_UNSUPPORTED" },
    });
  });

  it("fails closed when pm install does not report Success", async () => {
    const { result } = await installFromContent({
      exec: async ({ command }) => {
        if (command.startsWith("pm "))
          return Buffer.from("Failure [INSTALL_FAILED_INVALID_APK]\n");
        return Buffer.from("");
      },
    });
    expect(result?.status).toBe(502);
    expect(result?.body).toMatchObject({
      error: { code: "STF_COMMAND_FAILED" },
    });
  });
});
