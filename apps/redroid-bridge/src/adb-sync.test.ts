import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { describe, expect, it } from "vitest";

import {
  adbSyncPull,
  adbSyncPush,
  encodeSyncData,
  encodeSyncDone,
  encodeSyncRecv,
  encodeSyncSend,
  encodeSyncStat,
  readSyncResponse,
  SYNC_MAX_CHUNK,
  SYNC_REGULAR_FILE_MODE,
} from "./adb-sync.js";

/** Stands in for the adb server so the sync exchange can be driven by hand. */
class FakeSocket extends EventEmitter {
  readonly writes: Buffer[] = [];
  destroyed = false;
  connecting = false;

  write(chunk: Buffer) {
    this.writes.push(Buffer.from(chunk));
    return true;
  }
  destroy() {
    this.destroyed = true;
    return this;
  }
  setNoDelay() {
    return this;
  }

  /** Everything written after the two host-protocol requests. */
  syncStream() {
    return Buffer.concat(this.writes.slice(2));
  }
  syncPacketIds() {
    return this.writes
      .slice(2)
      .map((chunk) => chunk.subarray(0, 4).toString("ascii"));
  }
}

const OKAY = Buffer.from("OKAY", "ascii");
const syncOkay = Buffer.concat([Buffer.from("OKAY", "ascii"), Buffer.alloc(4)]);
const syncFail = (reason: string) => {
  const body = Buffer.from(reason, "utf8");
  const header = Buffer.alloc(8);
  header.write("FAIL", 0, "ascii");
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const push = (
  source: AsyncIterable<Buffer>,
  serial = "127.0.0.1:5555",
): [Promise<{ bytes: number }>, FakeSocket] => {
  const socket = new FakeSocket();
  const pushing = adbSyncPush({
    host: "127.0.0.1",
    port: 5038,
    serial,
    remotePath: "/storage/emulated/0/Download/report.txt",
    mtimeSeconds: 1_700_000_000,
    source,
    createSocket: () => socket as unknown as Socket,
  });
  return [pushing, socket];
};

async function* body(...parts: Buffer[]) {
  for (const part of parts) yield part;
}

describe("adb sync packets", () => {
  it("sends a regular-file mode so adbd does not read the push as a symlink", () => {
    const packet = encodeSyncSend("/storage/emulated/0/a.txt", 33188);
    expect(packet.subarray(0, 4).toString("ascii")).toBe("SEND");
    expect(packet.subarray(8).toString("utf8")).toBe(
      "/storage/emulated/0/a.txt,33188",
    );
    expect(SYNC_REGULAR_FILE_MODE).toBe(33188);
  });

  it("rejects a path that would overflow the adbd request buffer", () => {
    expect(() =>
      encodeSyncSend(`/storage/emulated/0/${"a".repeat(1024)}`, 33188),
    ).toThrow(/too long/);
  });

  it("refuses a DATA packet over the 64 KiB protocol limit", () => {
    expect(() => encodeSyncData(Buffer.alloc(SYNC_MAX_CHUNK + 1))).toThrow(
      /too large/,
    );
  });

  it("carries the modification time in the DONE length field", () => {
    expect(encodeSyncDone(1_700_000_000).readUInt32LE(4)).toBe(1_700_000_000);
  });

  it("waits for the whole FAIL message before reporting it", () => {
    const failure = syncFail("remote couldn't create file");
    expect(readSyncResponse(failure.subarray(0, 10))).toEqual({
      status: "pending",
    });
    expect(readSyncResponse(failure)).toEqual({
      status: "failed",
      reason: "remote couldn't create file",
    });
  });
});

describe("adbSyncPush", () => {
  it("streams the body as SEND, DATA and DONE and reports the byte count", async () => {
    const [pushing, socket] = push(body(Buffer.from("hello ")));
    await flush();
    socket.emit("data", OKAY); // host:transport
    await flush();
    socket.emit("data", OKAY); // sync:
    await flush();
    socket.emit("data", syncOkay);

    await expect(pushing).resolves.toEqual({ bytes: 6 });
    expect(socket.writes[0]?.subarray(4).toString("utf8")).toBe(
      "host:transport:127.0.0.1:5555",
    );
    expect(socket.writes[1]?.subarray(4).toString("utf8")).toBe("sync:");
    expect(socket.syncPacketIds()).toEqual(["SEND", "DATA", "DONE", "QUIT"]);
    expect(
      socket
        .syncStream()
        .subarray(8, 8 + 45)
        .toString("utf8"),
    ).toBe("/storage/emulated/0/Download/report.txt,33188");
    expect(socket.destroyed).toBe(true);
  });

  it("splits a body chunk larger than one DATA packet", async () => {
    const [pushing, socket] = push(body(Buffer.alloc(SYNC_MAX_CHUNK + 10)));
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", syncOkay);

    await expect(pushing).resolves.toEqual({ bytes: SYNC_MAX_CHUNK + 10 });
    const dataLengths = socket.writes
      .filter((chunk) => chunk.subarray(0, 4).toString("ascii") === "DATA")
      .map((chunk) => chunk.readUInt32LE(4));
    expect(dataLengths).toEqual([SYNC_MAX_CHUNK, 10]);
  });

  it("surfaces the reason adbd refused the file", async () => {
    const [pushing, socket] = push(body(Buffer.from("x")));
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", syncFail("Permission denied"));

    await expect(pushing).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      message: "Permission denied",
    });
  });

  it("fails the push when the device is not a published loopback endpoint", async () => {
    await expect(
      adbSyncPush({
        host: "127.0.0.1",
        port: 5038,
        serial: "10.0.0.5:5555",
        remotePath: "/storage/emulated/0/a.txt",
        source: body(Buffer.from("x")),
        createSocket: () => {
          throw new Error("must not dial");
        },
      }),
    ).rejects.toMatchObject({ code: "ADB_TARGET_REJECTED" });
  });

  it("fails the pending step when adb closes mid-exchange", async () => {
    const [pushing, socket] = push(body(Buffer.from("x")));
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("close");

    await expect(pushing).rejects.toMatchObject({ code: "ADB_UNAVAILABLE" });
  });
});

const syncStat = (mode: number, size: number, mtime = 1_700_000_000) => {
  const packet = Buffer.alloc(16);
  packet.write("STAT", 0, "ascii");
  packet.writeUInt32LE(mode, 4);
  packet.writeUInt32LE(size, 8);
  packet.writeUInt32LE(mtime, 12);
  return packet;
};

const pull = (
  remotePath = "/storage/emulated/0/Download/payload.bin",
  serial = "127.0.0.1:5555",
): [Promise<Buffer>, FakeSocket] => {
  const socket = new FakeSocket();
  const pulling = adbSyncPull({
    host: "127.0.0.1",
    port: 5038,
    serial,
    remotePath,
    maxBytes: 1024,
    createSocket: () => socket as unknown as Socket,
  });
  return [pulling, socket];
};

describe("adbSyncPull", () => {
  it("STATs then RECVs a regular file and returns the payload", async () => {
    const payload = Buffer.from("pulled-bytes");
    const [pulling, socket] = pull();
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", syncStat(0o100644, payload.length));
    await flush();
    socket.emit(
      "data",
      Buffer.concat([encodeSyncData(payload), encodeSyncDone(0)]),
    );

    await expect(pulling).resolves.toEqual(payload);
    expect(socket.writes[1]?.subarray(4).toString("utf8")).toBe("sync:");
    expect(socket.syncPacketIds()).toEqual(["STAT", "RECV", "QUIT"]);
    expect(
      encodeSyncStat("/storage/emulated/0/Download/payload.bin")
        .subarray(0, 4)
        .toString("ascii"),
    ).toBe("STAT");
    expect(
      encodeSyncRecv("/storage/emulated/0/Download/payload.bin")
        .subarray(0, 4)
        .toString("ascii"),
    ).toBe("RECV");
    expect(socket.destroyed).toBe(true);
  });

  it("rejects a symlink before issuing RECV", async () => {
    const [pulling, socket] = pull();
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", syncStat(0o120777, 12));

    await expect(pulling).rejects.toMatchObject({ code: "SYMLINK_REJECTED" });
    expect(socket.syncPacketIds()).toEqual(["STAT", "QUIT"]);
  });

  it("rejects a directory", async () => {
    const [pulling, socket] = pull();
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", OKAY);
    await flush();
    socket.emit("data", syncStat(0o040755, 0));

    await expect(pulling).rejects.toMatchObject({ code: "PATH_INVALID" });
  });

  it("fails when the device is not a published loopback endpoint", async () => {
    await expect(
      adbSyncPull({
        host: "127.0.0.1",
        port: 5038,
        serial: "10.0.0.5:5555",
        remotePath: "/storage/emulated/0/a.txt",
        maxBytes: 10,
        createSocket: () => {
          throw new Error("must not dial");
        },
      }),
    ).rejects.toMatchObject({ code: "ADB_TARGET_REJECTED" });
  });
});
