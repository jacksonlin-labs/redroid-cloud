import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import {
  phase4ServerMessageSchema,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import { AdbExecutor } from "./adb-exec.js";
import type { AuditMetadata, DeviceChannel } from "./device-backend.js";
import { fileListEntry, NativeFiles } from "./native-files.js";
import { Phase5ContentRegistry } from "./phase5-content.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

const root = new URL("../fixtures/adb/", import.meta.url);
const fixture = (version: string, name: string) =>
  readFileSync(new URL(`${version}/${name}`, root));

const grant = {
  serial: "127.0.0.1:56000",
  instanceId: "ins-1",
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  userId: "33333333-3333-4333-8333-333333333333",
  webSessionId: "22222222-2222-4222-8222-222222222222",
  capabilities: ["files.list", "files.download", "screenshot"],
} as unknown as Phase4TicketGrant;

let server: FakeAdbServer | null = null;
let dir = "";
afterEach(async () => {
  await server?.close();
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** stat_v2 / lstat_v2 reply (构造). */
const statV2 = (
  id: "LST2" | "STA2",
  fields: { error?: number; mode: number; size: bigint },
) => {
  const body = Buffer.alloc(72);
  body.write(id, 0, "ascii");
  body.writeUInt32LE(fields.error ?? 0, 4);
  body.writeUInt32LE(fields.mode, 24);
  body.writeBigUInt64LE(fields.size, 40);
  body.writeBigInt64LE(1_790_000_000n, 56);
  return body;
};
/** DATA … DONE for a RECV (构造). */
const recvReply = (content: Buffer, chunk = 64 * 1024) => {
  const parts: Buffer[] = [];
  for (let offset = 0; offset < content.length; offset += chunk) {
    const slice = content.subarray(offset, offset + chunk);
    const header = Buffer.alloc(8);
    header.write("DATA", 0, "ascii");
    header.writeUInt32LE(slice.length, 4);
    parts.push(header, slice);
  }
  const done = Buffer.alloc(8);
  done.write("DONE", 0, "ascii");
  return Buffer.concat([...parts, done]);
};

/**
 * A fake 5038: features, transport OKAY, `exec:` from `exec`, and sync
 * requests answered by `sync(id, path)`.
 */
const setup = async (options: {
  features?: string;
  exec?: (command: string) => Buffer;
  sync?: (id: string, remote: string) => Buffer;
}) => {
  const requests: Array<{ id: string; path: string }> = [];
  const services: string[] = [];
  server = await startFakeAdbServer((service, connection) => {
    services.push(service);
    if (service.endsWith(":features"))
      connection.reply(options.features ?? "shell_v2,ls_v2,stat_v2");
    else if (service.startsWith("host:transport:")) connection.okay();
    else if (service.startsWith("exec:"))
      connection.socket.end(
        Buffer.concat([
          Buffer.from("OKAY"),
          options.exec?.(service.slice(5)) ?? Buffer.alloc(0),
        ]),
      );
    else if (service === "sync:") {
      connection.okay();
      let buffered = Buffer.alloc(0);
      connection.raw((chunk) => {
        buffered = Buffer.concat([buffered, chunk]);
        while (buffered.length >= 8) {
          const id = buffered.subarray(0, 4).toString("ascii");
          const length = id === "QUIT" ? 0 : buffered.readUInt32LE(4);
          if (buffered.length < 8 + length) return;
          const remote = buffered.subarray(8, 8 + length).toString("utf8");
          buffered = buffered.subarray(8 + length);
          if (id === "QUIT") continue;
          requests.push({ id, path: remote });
          connection.socket.write(
            options.sync?.(id, remote) ?? Buffer.alloc(0),
          );
        }
      });
    }
  });
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const audits: Array<{ action: string; metadata?: AuditMetadata }> = [];
  const channel = {
    grant,
    emit: (type: string, payload: Record<string, unknown>) => {
      phase4ServerMessageSchema.parse({ version: 1, type, payload });
      events.push({ type, payload });
    },
    bufferedAmount: () => 0,
    audit: async (action: string, metadata?: AuditMetadata) => {
      audits.push({ action, ...(metadata ? { metadata } : {}) });
    },
    signal: new AbortController().signal,
  } as unknown as DeviceChannel;
  dir = mkdtempSync(path.join(tmpdir(), "sr-t10-"));
  const registry = new Phase5ContentRegistry(dir);
  const adbServer = { host: "127.0.0.1", port: server.port };
  const files = new NativeFiles(
    channel,
    new AdbExecutor(adbServer),
    adbServer,
    registry,
  );
  return { files, events, audits, requests, services, registry };
};

describe("file.list against the LAN recordings", () => {
  it.each([
    ["14-gms", "sync-lis2-sdcard.bin", "shell_v2,ls_v2,stat_v2", "LIS2"],
    ["13", "sync-list-sdcard.bin", "shell_v2,cmd", "LIST"],
  ])(
    "Android %s: %s via %s",
    async (version, recording, features, expected) => {
      const { files, events, requests } = await setup({
        features,
        sync: () => fixture(version, recording),
      });
      await expect(files.list({ path: "/sdcard" })).resolves.toMatchObject({
        count: expect.any(Number),
      });
      expect(requests[0]).toEqual({
        id: expected,
        path: "/storage/emulated/0",
      });
      const listing = events.find((event) => event.type === "file.list")
        ?.payload as {
        path: string;
        parent: string | null;
        entries: Array<Record<string, unknown>>;
      };
      expect(listing.path).toBe("/storage/emulated/0");
      expect(listing.parent).toBeNull();
      const download = listing.entries.find(
        (entry) => entry.name === "Download",
      );
      expect(download).toMatchObject({
        path: "/storage/emulated/0/Download",
        type: "directory",
        permission: expect.stringMatching(/^0[0-7]{4}$/),
        modifiedAt: expect.stringMatching(/^20\d\d-/),
      });
      expect(
        listing.entries.some(
          (entry) => entry.name === "." || entry.name === "..",
        ),
      ).toBe(false);
    },
  );

  it("names a parent below shared storage and rejects paths outside it before dialling", async () => {
    const { files, events, services } = await setup({
      sync: () => fixture("14-gms", "sync-lis2-sdcard.bin"),
    });
    await files.list({ path: "/sdcard/Download" });
    expect(events[0]?.payload.parent).toBe("/storage/emulated/0");
    const before = services.length;
    await expect(files.list({ path: "/data/local/tmp" })).rejects.toMatchObject(
      {
        code: "PATH_TRAVERSAL_REJECTED",
      },
    );
    await expect(
      files.list({ path: "/sdcard/../../data" }),
    ).rejects.toMatchObject({
      code: "PATH_TRAVERSAL_REJECTED",
    });
    expect(services.length).toBe(before);
  });

  it("maps modes and drops names that cannot be a path segment (构造)", () => {
    expect(
      fileListEntry("/storage/emulated/0", {
        name: "a\nb",
        mode: 0o100644,
        size: 1,
        mtime: 1,
      }),
    ).toBeNull();
    expect(
      fileListEntry("/storage/emulated/0", {
        name: "link",
        mode: 0o120777,
        size: 9,
        mtime: 0,
      }),
    ).toEqual({
      name: "link",
      path: "/storage/emulated/0/link",
      type: "other",
      size: 9,
      modifiedAt: null,
      permission: "00777",
    });
  });
});

describe("file.download", () => {
  it("lstats, then streams RECV into the registry with matching bytes", async () => {
    const content = Buffer.from(
      Array.from({ length: 300_000 }, (_, index) => (index * 7) % 251),
    );
    const { files, events, audits, requests, registry } = await setup({
      sync: (id) =>
        id === "LST2"
          ? statV2("LST2", { mode: 0o100660, size: BigInt(content.length) })
          : recvReply(content),
    });
    const result = await files.download({ path: "/sdcard/Download/a.bin" });
    expect(requests.map((request) => request.id)).toEqual(["LST2", "RECV"]);
    expect(requests[1]?.path).toBe("/storage/emulated/0/Download/a.bin");
    expect(result.size).toBe(content.length);
    const record = registry.get(String(result.ref), grant) as unknown as {
      path: string;
    };
    const stored = readFileSync(record.path);
    expect(createHash("sha256").update(stored).digest("hex")).toBe(
      createHash("sha256").update(content).digest("hex"),
    );
    expect(events.at(-1)).toMatchObject({
      type: "transfer.ready",
      payload: { kind: "file" },
    });
    // Size only; the path never reaches the audit.
    expect(audits).toEqual([
      {
        action: "stf.control.file-download",
        metadata: { bytes: content.length },
      },
    ]);
  });

  it("rejects the /sdcard symlink as recorded, a directory and a missing path", async () => {
    const symlink = await setup({
      sync: () => fixture("14-gms", "sync-lst2-sdcard.bin"),
    });
    await expect(
      symlink.files.download({ path: "/sdcard" }),
    ).rejects.toMatchObject({
      code: "SYMLINK_REJECTED",
    });
    await server?.close();
    const directory = await setup({
      sync: () => statV2("LST2", { mode: 0o40771, size: 4096n }),
    });
    await expect(
      directory.files.download({ path: "/sdcard/Download" }),
    ).rejects.toMatchObject({
      code: "PATH_INVALID",
    });
    await server?.close();
    const missing = await setup({
      sync: () => statV2("LST2", { error: 2, mode: 0, size: 0n }),
    });
    await expect(
      missing.files.download({ path: "/sdcard/none" }),
    ).rejects.toMatchObject({
      code: "PATH_INVALID",
    });
    expect(missing.requests.map((request) => request.id)).toEqual(["LST2"]);
  });

  it("refuses a file over 512 MiB before transferring anything", async () => {
    const { files, requests } = await setup({
      sync: () =>
        statV2("LST2", { mode: 0o100644, size: 600n * 1024n * 1024n }),
    });
    await expect(
      files.download({ path: "/sdcard/big.img" }),
    ).rejects.toMatchObject({
      code: "MESSAGE_TOO_LARGE",
    });
    expect(requests.map((request) => request.id)).toEqual(["LST2"]);
  });

  it("uses v1 STAT (also an lstat) without stat_v2", async () => {
    const { files, requests } = await setup({
      features: "shell_v2",
      sync: () => fixture("13", "sync-stat-sdcard.bin"),
    });
    await expect(files.download({ path: "/sdcard" })).rejects.toMatchObject({
      code: "SYMLINK_REJECTED",
    });
    expect(requests[0]?.id).toBe("STAT");
  });
});

describe("screenshots", () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(5000, 7),
  ]);

  it("captures with exec:screencap -p, lists, and clears", async () => {
    const { files, events, audits, services } = await setup({
      exec: () => png,
    });
    const { id } = await files.captureScreenshot();
    expect(services).toContain("exec:screencap -p");
    const listed = events.find((event) => event.type === "screenshot.list")
      ?.payload as {
      items: Array<{ id: string; size: number }>;
    };
    expect(listed.items).toEqual([
      expect.objectContaining({ id, size: png.length }),
    ]);
    expect(audits[0]).toEqual({
      action: "stf.control.screenshot-capture",
      metadata: { bytes: png.length },
    });
    await files.screenshotClear();
    expect(events.at(-1)).toEqual({
      type: "screenshot.list",
      payload: { items: [] },
    });
  });

  it("fails rather than storing something that is not a PNG", async () => {
    const { files } = await setup({
      exec: () => Buffer.from("screencap: error"),
    });
    await expect(files.captureScreenshot()).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
    });
  });
});
