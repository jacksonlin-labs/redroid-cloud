/**
 * Pushing a file to a device over the adb sync service.
 *
 * STF v3.7.9 can only pull (`fs.retrieve`); it has no push transaction and its
 * storage upload path is APK-specific. The interactive shell already dials the
 * local adb server directly (`adb-shell.ts`), so an upload takes the same
 * route: `host:transport:<serial>`, then `sync:`, then a SEND/DATA/DONE
 * exchange. Nothing is buffered on disk — the HTTP body streams straight into
 * DATA packets.
 *
 * Reference: AOSP `packages/modules/adb/SYNC.TXT` and `file_sync_service.cpp`.
 */

import { connect as netConnect, type Socket } from "node:net";

import {
  adbHostMessage,
  isLoopbackAdbSerial,
  readAdbStatus,
} from "./adb-shell.js";

/** SYNC.TXT caps a DATA packet at 64 KiB. */
export const SYNC_MAX_CHUNK = 64 * 1024;
/** adbd reads the SEND request into a fixed 1024-byte buffer. */
const SYNC_MAX_REQUEST = 1024;
/**
 * `do_send` masks the mode with 0777 but still inspects it for S_IFLNK, so a
 * full regular-file mode is what keeps a push from being read as a symlink.
 */
export const SYNC_REGULAR_FILE_MODE = 0o100644;

const syncHeader = (id: string, length: number): Buffer => {
  const header = Buffer.alloc(8);
  header.write(id, 0, "ascii");
  header.writeUInt32LE(length, 4);
  return header;
};

export const encodeSyncSend = (remotePath: string, mode: number): Buffer => {
  const body = Buffer.from(`${remotePath},${mode}`, "utf8");
  if (body.length > SYNC_MAX_REQUEST)
    throw Object.assign(new Error("adb sync path too long"), {
      code: "PATH_INVALID",
    });
  return Buffer.concat([syncHeader("SEND", body.length), body]);
};

const encodeSyncPath = (id: string, remotePath: string): Buffer => {
  const body = Buffer.from(remotePath, "utf8");
  if (body.length > SYNC_MAX_REQUEST)
    throw Object.assign(new Error("adb sync path too long"), {
      code: "PATH_INVALID",
    });
  return Buffer.concat([syncHeader(id, body.length), body]);
};

export const encodeSyncStat = (remotePath: string): Buffer =>
  encodeSyncPath("STAT", remotePath);

export const encodeSyncRecv = (remotePath: string): Buffer =>
  encodeSyncPath("RECV", remotePath);

export const encodeSyncData = (chunk: Buffer): Buffer => {
  if (chunk.length > SYNC_MAX_CHUNK)
    throw Object.assign(new Error("adb sync chunk too large"), {
      code: "MESSAGE_TOO_LARGE",
    });
  return Buffer.concat([syncHeader("DATA", chunk.length), chunk]);
};

export const encodeSyncDone = (mtimeSeconds: number): Buffer =>
  syncHeader("DONE", mtimeSeconds);

export const SYNC_QUIT = syncHeader("QUIT", 0);

export type SyncResponse =
  | { status: "pending" }
  | { status: "ok"; rest: Buffer }
  | { status: "failed"; reason: string };

/**
 * Reads one sync reply. Unlike the host protocol, every sync packet carries a
 * length, and adbd may answer FAIL before the last DATA packet is written.
 */
export const readSyncResponse = (buffered: Buffer): SyncResponse => {
  if (buffered.length < 8) return { status: "pending" };
  const id = buffered.subarray(0, 4).toString("ascii");
  const length = buffered.readUInt32LE(4);
  if (id === "OKAY") return { status: "ok", rest: buffered.subarray(8) };
  if (id !== "FAIL")
    return { status: "failed", reason: `unexpected adb sync reply ${id}` };
  if (length > SYNC_MAX_CHUNK)
    return { status: "failed", reason: "malformed adb sync failure length" };
  if (buffered.length < 8 + length) return { status: "pending" };
  return {
    status: "failed",
    reason: buffered.subarray(8, 8 + length).toString("utf8"),
  };
};

export interface AdbSyncPushOptions {
  host: string;
  port: number;
  serial: string;
  remotePath: string;
  source: AsyncIterable<Buffer | Uint8Array>;
  mode?: number;
  mtimeSeconds?: number;
  connectTimeoutMs?: number;
  /** Injectable so the exchange can be tested without a real adb server. */
  createSocket?: (port: number, host: string) => Socket;
}

export interface AdbSyncPullOptions {
  host: string;
  port: number;
  serial: string;
  remotePath: string;
  maxBytes: number;
  connectTimeoutMs?: number;
  createSocket?: (port: number, host: string) => Socket;
}

type Reader<T> = (
  buffered: Buffer,
) => { done: false } | { done: true; value: T; rest: Buffer };

const adbError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/**
 * A socket whose reads are consumed as awaited protocol steps rather than
 * events, so the push reads as the linear exchange it is. Any close or error
 * fails the pending step instead of hanging the upload.
 */
class SyncSocket {
  private buffered: Buffer = Buffer.alloc(0);
  private waiting: {
    read: Reader<unknown>;
    resolve: (value: never) => void;
    reject: (error: Error) => void;
  } | null = null;
  private failure: Error | null = null;

  constructor(private readonly socket: Socket) {
    socket.setNoDelay(true);
    socket.on("data", (chunk: Buffer) => {
      this.buffered =
        this.buffered.length === 0
          ? chunk
          : Buffer.concat([this.buffered, chunk]);
      this.settle();
    });
    socket.on("error", (error) =>
      this.fail(adbError("ADB_UNAVAILABLE", error.message)),
    );
    socket.on("close", () =>
      this.fail(adbError("ADB_UNAVAILABLE", "adb closed the connection")),
    );
  }

  private fail(error: Error) {
    this.failure ??= error;
    const waiting = this.waiting;
    this.waiting = null;
    waiting?.reject(error);
  }

  private settle() {
    const waiting = this.waiting;
    if (!waiting) return;
    let result;
    try {
      result = waiting.read(this.buffered);
    } catch (error) {
      // A rejected step must not escape as an unhandled `data` listener throw.
      this.waiting = null;
      waiting.reject(error as Error);
      return;
    }
    if (!result.done) return;
    this.waiting = null;
    this.buffered = result.rest;
    (waiting.resolve as (value: unknown) => void)(result.value);
  }

  read<T>(read: Reader<T>): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<T>((resolve, reject) => {
      this.waiting = {
        read: read as Reader<unknown>,
        resolve: resolve as (value: never) => void,
        reject,
      };
      this.settle();
    });
  }

  /** Honours backpressure so a fast body cannot outrun the device. */
  write(chunk: Buffer): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      if (this.socket.write(chunk)) {
        resolve();
        return;
      }
      const onDrain = () => {
        this.socket.off("error", onError);
        resolve();
      };
      const onError = (error: Error) => {
        this.socket.off("drain", onDrain);
        reject(adbError("ADB_UNAVAILABLE", error.message));
      };
      this.socket.once("drain", onDrain);
      this.socket.once("error", onError);
    });
  }

  destroy() {
    this.socket.destroy();
  }
}

const statusReader: Reader<void> = (buffered) => {
  const reply = readAdbStatus(buffered);
  if (reply.status === "pending") return { done: false };
  if (reply.status === "failed")
    throw adbError("ADB_TARGET_REJECTED", reply.reason);
  return { done: true, value: undefined, rest: reply.rest };
};

const syncReader: Reader<void> = (buffered) => {
  const reply = readSyncResponse(buffered);
  if (reply.status === "pending") return { done: false };
  if (reply.status === "failed")
    throw adbError("STF_COMMAND_FAILED", reply.reason);
  return { done: true, value: undefined, rest: reply.rest };
};

/**
 * Streams `source` into `remotePath` on the device and resolves with the byte
 * count adbd accepted.
 */
export const adbSyncPush = async (
  options: AdbSyncPushOptions,
): Promise<{ bytes: number }> => {
  if (!isLoopbackAdbSerial(options.serial))
    throw adbError(
      "ADB_TARGET_REJECTED",
      "serial is not a loopback adb endpoint",
    );
  const create = options.createSocket ?? netConnect;
  const socket = create(options.port, options.host);
  const sync = new SyncSocket(socket);
  try {
    if (socket.connecting)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(adbError("ADB_UNAVAILABLE", "adb connect timed out")),
          options.connectTimeoutMs ?? 5_000,
        );
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(adbError("ADB_UNAVAILABLE", error.message));
        });
      });
    await sync.write(adbHostMessage(`host:transport:${options.serial}`));
    await sync.read(statusReader);
    await sync.write(adbHostMessage("sync:"));
    await sync.read(statusReader);
    await sync.write(
      encodeSyncSend(
        options.remotePath,
        options.mode ?? SYNC_REGULAR_FILE_MODE,
      ),
    );
    let bytes = 0;
    for await (const part of options.source) {
      let chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
      while (chunk.length > 0) {
        const slice = chunk.subarray(0, SYNC_MAX_CHUNK);
        chunk = chunk.subarray(slice.length);
        bytes += slice.length;
        await sync.write(encodeSyncData(slice));
      }
    }
    await sync.write(
      encodeSyncDone(options.mtimeSeconds ?? Math.floor(Date.now() / 1000)),
    );
    await sync.read(syncReader);
    // QUIT is best effort: the file is already committed once OKAY arrives.
    await sync.write(SYNC_QUIT).catch(() => {});
    return { bytes };
  } finally {
    sync.destroy();
  }
};

type StatInfo = { mode: number; size: number; mtime: number };

const statReader: Reader<StatInfo> = (buffered) => {
  if (buffered.length < 16) return { done: false };
  const id = buffered.subarray(0, 4).toString("ascii");
  if (id !== "STAT")
    throw adbError("ADB_PROTOCOL_ERROR", `unexpected adb sync reply ${id}`);
  return {
    done: true,
    value: {
      mode: buffered.readUInt32LE(4),
      size: buffered.readUInt32LE(8),
      mtime: buffered.readUInt32LE(12),
    },
    rest: buffered.subarray(16),
  };
};

type RecvPacket = { kind: "data"; payload: Buffer } | { kind: "done" };

const recvReader: Reader<RecvPacket> = (buffered) => {
  if (buffered.length < 8) return { done: false };
  const id = buffered.subarray(0, 4).toString("ascii");
  const length = buffered.readUInt32LE(4);
  if (id === "DONE")
    return { done: true, value: { kind: "done" }, rest: buffered.subarray(8) };
  if (id === "FAIL") {
    if (length > SYNC_MAX_CHUNK)
      throw adbError("ADB_PROTOCOL_ERROR", "malformed adb sync failure length");
    if (buffered.length < 8 + length) return { done: false };
    throw adbError(
      "STF_COMMAND_FAILED",
      buffered.subarray(8, 8 + length).toString("utf8"),
    );
  }
  if (id !== "DATA")
    throw adbError("ADB_PROTOCOL_ERROR", `unexpected adb sync reply ${id}`);
  if (length > SYNC_MAX_CHUNK)
    throw adbError("MESSAGE_TOO_LARGE", "adb sync chunk too large");
  if (buffered.length < 8 + length) return { done: false };
  return {
    done: true,
    value: {
      kind: "data",
      payload: buffered.subarray(8, 8 + length),
    },
    rest: buffered.subarray(8 + length),
  };
};

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/**
 * STATs `remotePath` then RECVs it. Symlinks and directories are refused
 * before the file body is transferred.
 */
export const adbSyncPull = async (
  options: AdbSyncPullOptions,
): Promise<Buffer> => {
  if (!isLoopbackAdbSerial(options.serial))
    throw adbError(
      "ADB_TARGET_REJECTED",
      "serial is not a loopback adb endpoint",
    );
  const create = options.createSocket ?? netConnect;
  const socket = create(options.port, options.host);
  const sync = new SyncSocket(socket);
  try {
    if (socket.connecting)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(adbError("ADB_UNAVAILABLE", "adb connect timed out")),
          options.connectTimeoutMs ?? 5_000,
        );
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(adbError("ADB_UNAVAILABLE", error.message));
        });
      });
    await sync.write(adbHostMessage(`host:transport:${options.serial}`));
    await sync.read(statusReader);
    await sync.write(adbHostMessage("sync:"));
    await sync.read(statusReader);
    await sync.write(encodeSyncStat(options.remotePath));
    const stat = await sync.read(statReader);
    if (stat.mode === 0 && stat.size === 0 && stat.mtime === 0)
      throw adbError("PATH_INVALID", "file missing");
    const kind = stat.mode & S_IFMT;
    if (kind === S_IFLNK)
      throw adbError("SYMLINK_REJECTED", "symlink rejected");
    if (kind === S_IFDIR)
      throw adbError("PATH_INVALID", "directory download rejected");
    if (kind !== S_IFREG)
      throw adbError("PATH_INVALID", "non-regular file rejected");
    if (stat.size > options.maxBytes)
      throw adbError("CONTENT_TOO_LARGE", "content too large");
    await sync.write(encodeSyncRecv(options.remotePath));
    const parts: Buffer[] = [];
    let received = 0;
    for (;;) {
      const packet = await sync.read(recvReader);
      if (packet.kind === "done") break;
      received += packet.payload.length;
      if (received > options.maxBytes)
        throw adbError("CONTENT_TOO_LARGE", "content too large");
      parts.push(packet.payload);
    }
    await sync.write(SYNC_QUIT).catch(() => {});
    return Buffer.concat(parts);
  } catch (error) {
    await sync.write(SYNC_QUIT).catch(() => {});
    throw error;
  } finally {
    sync.destroy();
  }
};

export interface AdbSyncTarget {
  host: string;
  port: number;
  serial: string;
  connectTimeoutMs?: number;
  createSocket?: (port: number, host: string) => Socket;
}

/** `transport` + `sync:`; the returned socket speaks the sync protocol. */
const openSync = async (target: AdbSyncTarget): Promise<SyncSocket> => {
  if (!isLoopbackAdbSerial(target.serial))
    throw adbError(
      "ADB_TARGET_REJECTED",
      "serial is not a loopback adb endpoint",
    );
  const create = target.createSocket ?? netConnect;
  const socket = create(target.port, target.host);
  const sync = new SyncSocket(socket);
  try {
    if (socket.connecting)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(adbError("ADB_UNAVAILABLE", "adb connect timed out")),
          target.connectTimeoutMs ?? 5_000,
        );
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(adbError("ADB_UNAVAILABLE", error.message));
        });
      });
    await sync.write(adbHostMessage(`host:transport:${target.serial}`));
    await sync.read(statusReader);
    await sync.write(adbHostMessage("sync:"));
    await sync.read(statusReader);
    return sync;
  } catch (error) {
    sync.destroy();
    throw error;
  }
};

/** Names longer than PATH_MAX are not something adbd produces. */
const SYNC_MAX_NAME = 4096;
/** `syncmsg::dent_v1`: id, mode, size, mtime, namelen. */
const DENT_V1_BYTES = 20;
/**
 * `syncmsg::dent_v2` (packed): id, error, dev u64, ino u64, mode, nlink, uid,
 * gid, size u64, atime i64, mtime i64, ctime i64, namelen.
 */
const DENT_V2_BYTES = 76;
/** `syncmsg::stat_v2`: `dent_v2` without the trailing namelen. */
const STAT_V2_BYTES = 72;

export interface SyncDirEntry {
  name: string;
  mode: number;
  /** Bytes. `LIS2` carries 64 bits; past 2^53 precision is lost, not wrapped. */
  size: number;
  /** Seconds since the epoch. */
  mtime: number;
}

export interface SyncStat {
  /** `false` when the path does not exist or could not be stat'ed. */
  exists: boolean;
  mode: number;
  size: number;
  mtime: number;
  /** errno reported by `STA2` / `LST2`; always 0 for v1 `STAT`. */
  error: number;
}

type DentPacket = { kind: "entry"; entry: SyncDirEntry } | { kind: "done" };

const dentReader =
  (v2: boolean): Reader<DentPacket> =>
  (buffered) => {
    const header = v2 ? DENT_V2_BYTES : DENT_V1_BYTES;
    if (buffered.length < 4) return { done: false };
    const id = buffered.subarray(0, 4).toString("ascii");
    if (id === "FAIL") {
      if (buffered.length < 8) return { done: false };
      const length = buffered.readUInt32LE(4);
      if (length > SYNC_MAX_CHUNK)
        throw adbError(
          "ADB_PROTOCOL_ERROR",
          "malformed adb sync failure length",
        );
      if (buffered.length < 8 + length) return { done: false };
      throw adbError(
        "STF_COMMAND_FAILED",
        buffered.subarray(8, 8 + length).toString("utf8"),
      );
    }
    if (id !== "DONE" && id !== (v2 ? "DNT2" : "DENT"))
      throw adbError("ADB_PROTOCOL_ERROR", `unexpected adb sync reply ${id}`);
    if (buffered.length < header) return { done: false };
    if (id === "DONE")
      return {
        done: true,
        value: { kind: "done" },
        rest: buffered.subarray(header),
      };
    const nameLength = buffered.readUInt32LE(header - 4);
    if (nameLength > SYNC_MAX_NAME)
      throw adbError("ADB_PROTOCOL_ERROR", "adb sync name too long");
    if (buffered.length < header + nameLength) return { done: false };
    const name = buffered
      .subarray(header, header + nameLength)
      .toString("utf8");
    const entry: SyncDirEntry = v2
      ? {
          name,
          mode: buffered.readUInt32LE(24),
          size: Number(buffered.readBigUInt64LE(40)),
          mtime: Number(buffered.readBigInt64LE(56)),
        }
      : {
          name,
          mode: buffered.readUInt32LE(4),
          size: buffered.readUInt32LE(8),
          mtime: buffered.readUInt32LE(12),
        };
    return {
      done: true,
      value: { kind: "entry", entry },
      rest: buffered.subarray(header + nameLength),
    };
  };

/**
 * Lists `remotePath` with `LIS2` (`v2`, 64-bit sizes; needs the `ls_v2`
 * feature) or `LIST`. Stops reading past `maxEntries` and reports it.
 */
export const adbSyncList = async (
  options: AdbSyncTarget & {
    remotePath: string;
    v2: boolean;
    maxEntries: number;
  },
): Promise<{ entries: SyncDirEntry[]; truncated: boolean }> => {
  const sync = await openSync(options);
  try {
    await sync.write(
      encodeSyncPath(options.v2 ? "LIS2" : "LIST", options.remotePath),
    );
    const entries: SyncDirEntry[] = [];
    const read = dentReader(options.v2);
    for (;;) {
      const packet = await sync.read(read);
      if (packet.kind === "done") break;
      if (entries.length >= options.maxEntries) {
        // The rest of the listing is not wanted; closing the socket ends it.
        return { entries, truncated: true };
      }
      entries.push(packet.entry);
    }
    await sync.write(SYNC_QUIT).catch(() => {});
    return { entries, truncated: false };
  } finally {
    sync.destroy();
  }
};

const statV2Reader =
  (expected: "STA2" | "LST2"): Reader<SyncStat> =>
  (buffered) => {
    if (buffered.length < 4) return { done: false };
    const id = buffered.subarray(0, 4).toString("ascii");
    if (id !== expected)
      throw adbError("ADB_PROTOCOL_ERROR", `unexpected adb sync reply ${id}`);
    if (buffered.length < STAT_V2_BYTES) return { done: false };
    const error = buffered.readUInt32LE(4);
    return {
      done: true,
      value: {
        exists: error === 0,
        error,
        mode: buffered.readUInt32LE(24),
        size: Number(buffered.readBigUInt64LE(40)),
        mtime: Number(buffered.readBigInt64LE(56)),
      },
      rest: buffered.subarray(STAT_V2_BYTES),
    };
  };

/**
 * Stats `remotePath`. `v2` needs the `stat_v2` feature. v1 `STAT` is an
 * lstat on the device; with `v2`, `follow:false` sends `LST2` (lstat) and
 * `follow:true` `STA2` (stat). A symlink is only visible without following.
 */
export const adbSyncStat = async (
  options: AdbSyncTarget & {
    remotePath: string;
    v2: boolean;
    follow?: boolean;
  },
): Promise<SyncStat> => {
  const sync = await openSync(options);
  try {
    if (!options.v2) {
      await sync.write(encodeSyncStat(options.remotePath));
      const stat = await sync.read(statReader);
      await sync.write(SYNC_QUIT).catch(() => {});
      return {
        exists: !(stat.mode === 0 && stat.size === 0 && stat.mtime === 0),
        error: 0,
        ...stat,
      };
    }
    const id = options.follow ? "STA2" : "LST2";
    await sync.write(encodeSyncPath(id, options.remotePath));
    const stat = await sync.read(statV2Reader(id));
    await sync.write(SYNC_QUIT).catch(() => {});
    return stat;
  } finally {
    sync.destroy();
  }
};

/**
 * RECVs `remotePath` as a stream of DATA payloads, for transfers too big to
 * buffer (file downloads up to 512 MiB go straight to disk). Stat first: RECV
 * itself follows symlinks and has no notion of "not a regular file". Ending
 * the iteration early closes the connection.
 */
export async function* adbSyncRecv(
  options: AdbSyncTarget & { remotePath: string; signal?: AbortSignal },
): AsyncGenerator<Buffer> {
  const sync = await openSync(options);
  const abort = () => sync.destroy();
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    await sync.write(encodeSyncRecv(options.remotePath));
    for (;;) {
      if (options.signal?.aborted)
        throw adbError("TRANSFER_CANCELED", "transfer canceled");
      const packet = await sync.read(recvReader);
      if (packet.kind === "done") break;
      // Copied: the reader's buffer is reused for the next packet.
      yield Buffer.from(packet.payload);
    }
    await sync.write(SYNC_QUIT).catch(() => {});
  } finally {
    options.signal?.removeEventListener("abort", abort);
    sync.destroy();
  }
}
