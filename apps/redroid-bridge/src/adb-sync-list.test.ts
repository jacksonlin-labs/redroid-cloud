import { afterEach, describe, expect, it } from "vitest";

import { adbSyncList, adbSyncStat } from "./adb-sync.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

const SERIAL = "127.0.0.1:56000";

/** dent_v1: id, mode, size, mtime, namelen + name (构造). */
const dentV1 = (name: string, mode: number, size: number, mtime: number) => {
  const nameBytes = Buffer.from(name, "utf8");
  const header = Buffer.alloc(20);
  header.write("DENT", 0, "ascii");
  header.writeUInt32LE(mode, 4);
  header.writeUInt32LE(size, 8);
  header.writeUInt32LE(mtime, 12);
  header.writeUInt32LE(nameBytes.length, 16);
  return Buffer.concat([header, nameBytes]);
};
const doneV1 = () => {
  const done = Buffer.alloc(20);
  done.write("DONE", 0, "ascii");
  return done;
};

/** stat_v2 / dent_v2 body shared by STA2, LST2 and DNT2 (构造). */
const v2Body = (
  id: string,
  fields: { error?: number; mode: number; size: bigint; mtime: bigint },
) => {
  const body = Buffer.alloc(72);
  body.write(id, 0, "ascii");
  body.writeUInt32LE(fields.error ?? 0, 4);
  body.writeBigUInt64LE(0x103n, 8); // dev
  body.writeBigUInt64LE(0x2001n, 16); // ino
  body.writeUInt32LE(fields.mode, 24);
  body.writeUInt32LE(1, 28); // nlink
  body.writeUInt32LE(1023, 32); // uid
  body.writeUInt32LE(1023, 36); // gid
  body.writeBigUInt64LE(fields.size, 40);
  body.writeBigInt64LE(fields.mtime - 10n, 48); // atime
  body.writeBigInt64LE(fields.mtime, 56);
  body.writeBigInt64LE(fields.mtime + 10n, 64); // ctime
  return body;
};
const dentV2 = (
  name: string,
  fields: { mode: number; size: bigint; mtime: bigint },
) => {
  const nameBytes = Buffer.from(name, "utf8");
  const nameLength = Buffer.alloc(4);
  nameLength.writeUInt32LE(nameBytes.length, 0);
  return Buffer.concat([v2Body("DNT2", fields), nameLength, nameBytes]);
};
const doneV2 = () => {
  const done = Buffer.alloc(76);
  done.write("DONE", 0, "ascii");
  return done;
};

/**
 * Answers transport and `sync:` with OKAY, then replies to the first sync
 * request with `reply`, written in `pieces` slices to exercise reassembly.
 */
const syncServer = async (
  onRequest: (id: string, path: string) => Buffer,
  pieces = 1,
) => {
  const requests: Array<{ id: string; path: string }> = [];
  server = await startFakeAdbServer((service, connection) => {
    if (service.startsWith("host:transport:")) {
      connection.okay();
      return;
    }
    if (service !== "sync:") return;
    connection.okay();
    let buffered = Buffer.alloc(0);
    connection.raw((chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 8) {
        const id = buffered.subarray(0, 4).toString("ascii");
        const length = buffered.readUInt32LE(4);
        if (buffered.length < 8 + length) return;
        const path = buffered.subarray(8, 8 + length).toString("utf8");
        buffered = buffered.subarray(8 + length);
        requests.push({ id, path });
        if (id === "QUIT") continue;
        const reply = onRequest(id, path);
        const step = Math.ceil(reply.length / pieces);
        for (let offset = 0; offset < reply.length; offset += step)
          connection.socket.write(reply.subarray(offset, offset + step));
      }
    });
  });
  return {
    target: { host: "127.0.0.1", port: server.port, serial: SERIAL },
    requests,
  };
};

describe("adbSyncList", () => {
  it("lists with LIST (v1) and stops at DONE", async () => {
    const { target, requests } = await syncServer(() =>
      Buffer.concat([
        dentV1("Download", 0o40771, 4096, 1_700_000_000),
        dentV1("notes.txt", 0o100660, 42, 1_700_000_100),
        doneV1(),
      ]),
    );
    const listing = await adbSyncList({
      ...target,
      remotePath: "/sdcard/",
      v2: false,
      maxEntries: 100,
    });
    expect(listing).toEqual({
      truncated: false,
      entries: [
        { name: "Download", mode: 0o40771, size: 4096, mtime: 1_700_000_000 },
        { name: "notes.txt", mode: 0o100660, size: 42, mtime: 1_700_000_100 },
      ],
    });
    // QUIT is best effort and may be cut off by the close.
    expect(requests[0]?.id).toBe("LIST");
    expect(requests[0]?.path).toBe("/sdcard/");
  });

  it("reads LIS2 sizes beyond 4 GiB", async () => {
    const big = 5n * 1024n * 1024n * 1024n + 7n;
    const { target, requests } = await syncServer(() =>
      Buffer.concat([
        dentV2("disk.img", {
          mode: 0o100644,
          size: big,
          mtime: 1_750_000_000n,
        }),
        doneV2(),
      ]),
    );
    const listing = await adbSyncList({
      ...target,
      remotePath: "/sdcard/Download",
      v2: true,
      maxEntries: 10,
    });
    expect(listing.entries).toEqual([
      {
        name: "disk.img",
        mode: 0o100644,
        size: Number(big),
        mtime: 1_750_000_000,
      },
    ]);
    expect(listing.entries[0]?.size).toBeGreaterThan(2 ** 32);
    expect(requests[0]?.id).toBe("LIS2");
  });

  it("gives the same entries however the reply is split", async () => {
    const reply = Buffer.concat([
      dentV2("a", { mode: 0o100644, size: 1n, mtime: 1n }),
      dentV2("目录", { mode: 0o40755, size: 4096n, mtime: 2n }),
      doneV2(),
    ]);
    for (const pieces of [1, 7, reply.length]) {
      const { target } = await syncServer(() => reply, pieces);
      const listing = await adbSyncList({
        ...target,
        remotePath: "/sdcard",
        v2: true,
        maxEntries: 10,
      });
      expect(listing.entries.map((entry) => entry.name)).toEqual(["a", "目录"]);
      await server?.close();
      server = null;
    }
  });

  it("stops reading past maxEntries and says so", async () => {
    const { target } = await syncServer(() =>
      Buffer.concat([
        dentV1("1", 0o100644, 1, 1),
        dentV1("2", 0o100644, 1, 1),
        dentV1("3", 0o100644, 1, 1),
        doneV1(),
      ]),
    );
    const listing = await adbSyncList({
      ...target,
      remotePath: "/sdcard",
      v2: false,
      maxEntries: 2,
    });
    expect(listing.truncated).toBe(true);
    expect(listing.entries.map((entry) => entry.name)).toEqual(["1", "2"]);
  });

  it("reports FAIL as STF_COMMAND_FAILED and a garbled id as a protocol error", async () => {
    const fail = Buffer.alloc(8);
    fail.write("FAIL", 0, "ascii");
    fail.writeUInt32LE(17, 4);
    const { target } = await syncServer(() =>
      Buffer.concat([fail, Buffer.from("Permission denied")]),
    );
    await expect(
      adbSyncList({ ...target, remotePath: "/data", v2: false, maxEntries: 1 }),
    ).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      message: "Permission denied",
    });
    await server?.close();
    const garbled = await syncServer(() => Buffer.from("WHAT".repeat(5)));
    await expect(
      adbSyncList({
        ...garbled.target,
        remotePath: "/sdcard",
        v2: false,
        maxEntries: 1,
      }),
    ).rejects.toMatchObject({ code: "ADB_PROTOCOL_ERROR" });
  });
});

describe("adbSyncStat", () => {
  it("v1 STAT is an lstat: /sdcard shows up as a symlink", async () => {
    const stat = Buffer.alloc(16);
    stat.write("STAT", 0, "ascii");
    stat.writeUInt32LE(0o120777, 4);
    stat.writeUInt32LE(21, 8);
    stat.writeUInt32LE(1_716_816_081, 12);
    const { target, requests } = await syncServer(() => stat);
    await expect(
      adbSyncStat({ ...target, remotePath: "/sdcard", v2: false }),
    ).resolves.toEqual({
      exists: true,
      error: 0,
      mode: 0o120777,
      size: 21,
      mtime: 1_716_816_081,
    });
    expect(requests[0]?.id).toBe("STAT");
  });

  it("v2 sends LST2 unless asked to follow, STA2 when following", async () => {
    const seen: string[] = [];
    const { target } = await syncServer((id) => {
      seen.push(id);
      return v2Body(id, {
        mode: id === "LST2" ? 0o120777 : 0o40771,
        size: 21n,
        mtime: 1_716_816_081n,
      });
    });
    const lstat = await adbSyncStat({
      ...target,
      remotePath: "/sdcard",
      v2: true,
    });
    expect(lstat.mode).toBe(0o120777);
    const stat = await adbSyncStat({
      ...target,
      remotePath: "/sdcard",
      v2: true,
      follow: true,
    });
    expect(stat.mode).toBe(0o40771);
    expect(seen).toEqual(["LST2", "STA2"]);
  });

  it("v2 carries errno for a missing path", async () => {
    const { target } = await syncServer((id) =>
      v2Body(id, { error: 2, mode: 0, size: 0n, mtime: 0n }),
    );
    await expect(
      adbSyncStat({ ...target, remotePath: "/sdcard/missing", v2: true }),
    ).resolves.toMatchObject({ exists: false, error: 2 });
  });

  it("refuses a non-loopback serial", async () => {
    await expect(
      adbSyncStat({
        host: "127.0.0.1",
        port: 1,
        serial: "192.0.2.10:5555",
        remotePath: "/sdcard",
        v2: true,
      }),
    ).rejects.toMatchObject({ code: "ADB_TARGET_REJECTED" });
  });
});
