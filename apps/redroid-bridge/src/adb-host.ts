/**
 * Host services of the local adb server (5038).
 *
 * Two shapes of request exist (AOSP `packages/modules/adb/SERVICES.TXT`):
 *
 * - host queries (`host:devices-l`, `host-serial:<s>:features`) answer
 *   `OKAY` followed by a 4-hex-digit length and that many bytes, then close;
 * - device services first switch the connection to one device with
 *   `host:transport:<serial>` and, after a second `OKAY`, the socket *is* the
 *   service stream (`shell,v2,raw:`, `exec:`, `sync:`, `reverse:` …).
 *
 * Only the Controller-published loopback serials are ever dialled.
 */

import { connect as netConnect, type Socket } from "node:net";

import {
  adbHostMessage,
  isLoopbackAdbSerial,
  readAdbStatus,
} from "./adb-shell.js";

const adbError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/** Where the adb server listens and how to reach it. */
export interface AdbServer {
  host: string;
  port: number;
  connectTimeoutMs?: number;
  /** Injectable so exchanges can be tested without a real adb server. */
  createSocket?: (port: number, host: string) => Socket;
}

type OpenedAdbService = { socket: Socket; leftover: Buffer };

/**
 * Opens `service` on `serial` and hands back the raw stream. Bytes the device
 * wrote together with the final `OKAY` are returned as `leftover`.
 */
export const openAdbService = async (options: {
  host: string;
  port: number;
  serial: string;
  service: string;
  createSocket?: (port: number, host: string) => Socket;
  connectTimeoutMs?: number;
}): Promise<OpenedAdbService> => {
  if (!isLoopbackAdbSerial(options.serial))
    throw adbError(
      "ADB_TARGET_REJECTED",
      "serial is not a loopback adb endpoint",
    );
  const create = options.createSocket ?? netConnect;
  const socket = create(options.port, options.host);
  socket.setNoDelay(true);
  let buffered = Buffer.alloc(0);
  let phase: "transport" | "service" | "stream" = "transport";
  let settled = false;

  try {
    return await new Promise<OpenedAdbService>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(adbError("ADB_UNAVAILABLE", "adb connect timed out")),
        options.connectTimeoutMs ?? 5_000,
      );
      const finish = (error: Error | null, value?: OpenedAdbService) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off("data", onData);
        socket.off("error", onError);
        socket.off("close", onClose);
        if (error) reject(error);
        else resolve(value as OpenedAdbService);
      };
      const onError = (error: Error) =>
        finish(adbError("ADB_UNAVAILABLE", error.message));
      const onClose = () =>
        finish(adbError("ADB_UNAVAILABLE", "adb closed the connection"));
      const onData = (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk]);
        const reply = readAdbStatus(buffered);
        if (reply.status === "pending") return;
        if (reply.status === "failed") {
          finish(adbError("ADB_TARGET_REJECTED", reply.reason));
          return;
        }
        buffered = Buffer.concat([reply.rest]);
        if (phase === "transport") {
          phase = "service";
          socket.write(adbHostMessage(options.service));
          if (buffered.length > 0) onData(Buffer.alloc(0));
          return;
        }
        phase = "stream";
        finish(null, { socket, leftover: buffered });
      };
      socket.on("data", onData);
      socket.on("error", onError);
      socket.on("close", onClose);
      const start = () =>
        socket.write(adbHostMessage(`host:transport:${options.serial}`));
      if (socket.connecting) socket.once("connect", start);
      else start();
    });
  } catch (error) {
    socket.destroy();
    throw error;
  }
};

/** Host replies are short lists; anything larger is a confused peer. */
const MAX_HOST_REPLY_BYTES = 1024 * 1024;

type HostReply =
  | { status: "pending" }
  | { status: "ok"; payload: Buffer }
  | { status: "failed"; reason: string };

/** `OKAY` + `xxxx` hex length + payload, or `FAIL` + `xxxx` + reason. */
export const readHostReply = (buffered: Buffer): HostReply => {
  if (buffered.length < 4) return { status: "pending" };
  const status = buffered.subarray(0, 4).toString("ascii");
  if (status === "FAIL") {
    const failed = readAdbStatus(buffered);
    if (failed.status === "pending") return { status: "pending" };
    if (failed.status === "failed")
      return { status: "failed", reason: failed.reason };
    return { status: "failed", reason: "malformed adb failure" };
  }
  if (status !== "OKAY")
    return { status: "failed", reason: `unexpected adb status ${status}` };
  if (buffered.length < 8) return { status: "pending" };
  const hex = buffered.subarray(4, 8).toString("ascii");
  if (!/^[0-9a-fA-F]{4}$/.test(hex))
    return { status: "failed", reason: "malformed adb reply length" };
  const length = Number.parseInt(hex, 16);
  if (buffered.length < 8 + length) return { status: "pending" };
  return { status: "ok", payload: buffered.subarray(8, 8 + length) };
};

/**
 * Sends one host query and resolves with its length-prefixed payload. The
 * request must not switch transport; it is answered by the adb server itself.
 */
export const adbHostQuery = async (
  server: AdbServer,
  service: string,
): Promise<Buffer> => {
  if (!/^host(-serial:[^:\s]+(:\d+)?)?:[a-z-]+$/.test(service))
    throw adbError("ADB_PROTOCOL_ERROR", "adb host query rejected");
  const create = server.createSocket ?? netConnect;
  const socket = create(server.port, server.host);
  socket.setNoDelay(true);
  let buffered = Buffer.alloc(0);
  let settled = false;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(
        () => finish(adbError("ADB_UNAVAILABLE", "adb host query timed out")),
        server.connectTimeoutMs ?? 5_000,
      );
      const finish = (error: Error | null, value?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off("data", onData);
        socket.off("error", onError);
        socket.off("close", onClose);
        if (error) reject(error);
        else resolve(value as Buffer);
      };
      const onError = (error: Error) =>
        finish(adbError("ADB_UNAVAILABLE", error.message));
      const onClose = () => {
        const reply = readHostReply(buffered);
        if (reply.status === "ok") finish(null, reply.payload);
        else finish(adbError("ADB_UNAVAILABLE", "adb closed the connection"));
      };
      const onData = (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk]);
        if (buffered.length > MAX_HOST_REPLY_BYTES + 8) {
          finish(adbError("ADB_PROTOCOL_ERROR", "adb host reply too large"));
          return;
        }
        const reply = readHostReply(buffered);
        if (reply.status === "pending") return;
        if (reply.status === "failed")
          finish(adbError("ADB_TARGET_REJECTED", reply.reason));
        else finish(null, Buffer.from(reply.payload));
      };
      socket.on("data", onData);
      socket.on("error", onError);
      socket.on("close", onClose);
      const start = () => socket.write(adbHostMessage(service));
      if (socket.connecting) socket.once("connect", start);
      else start();
    });
  } finally {
    socket.destroy();
  }
};

export type AdbDeviceState =
  | "device"
  | "offline"
  | "unauthorized"
  | "authorizing"
  | "connecting"
  | "bootloader"
  | "recovery"
  | "sideload"
  | "rescue"
  | "no permissions"
  | "unknown";

export interface AdbDeviceEntry {
  serial: string;
  state: AdbDeviceState;
  /** `product`, `model`, `device`, `transport_id` as printed by `-l`. */
  properties: Readonly<Record<string, string>>;
}

const KNOWN_STATES: ReadonlySet<string> = new Set([
  "device",
  "offline",
  "unauthorized",
  "authorizing",
  "connecting",
  "bootloader",
  "recovery",
  "sideload",
  "rescue",
]);

/**
 * Parses `host:devices-l`: one device per line, `serial` padded with spaces,
 * then the state, then `key:value` pairs. `no permissions` is the only state
 * containing a space and is followed by a bracketed hint, so it is matched
 * before splitting.
 */
export const parseDevicesLong = (text: string): AdbDeviceEntry[] => {
  const entries: AdbDeviceEntry[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "").trim();
    if (line.length === 0) continue;
    const match = /^(\S+)\s+(no permissions|\S+)(.*)$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    const properties: Record<string, string> = {};
    for (const token of (match[3] ?? "").trim().split(/\s+/)) {
      const separator = token.indexOf(":");
      if (separator <= 0) continue;
      properties[token.slice(0, separator)] = token.slice(separator + 1);
    }
    const state = match[2];
    entries.push({
      serial: match[1],
      state:
        state === "no permissions"
          ? "no permissions"
          : KNOWN_STATES.has(state)
            ? (state as AdbDeviceState)
            : "unknown",
      properties,
    });
  }
  return entries;
};

/** Every device the adb server knows, in any state. */
export const listDevices = async (
  server: AdbServer,
): Promise<AdbDeviceEntry[]> =>
  parseDevicesLong((await adbHostQuery(server, "host:devices-l")).toString());

/**
 * The feature set the adb server negotiated with `serial` (`shell_v2`,
 * `ls_v2`, `stat_v2`, …). Comma separated on the wire.
 */
export const deviceFeatures = async (
  server: AdbServer,
  serial: string,
): Promise<ReadonlySet<string>> => {
  if (!isLoopbackAdbSerial(serial))
    throw adbError(
      "ADB_TARGET_REJECTED",
      "serial is not a loopback adb endpoint",
    );
  const payload = await adbHostQuery(server, `host-serial:${serial}:features`);
  return new Set(
    payload
      .toString("ascii")
      .split(",")
      .map((feature) => feature.trim())
      .filter((feature) => /^[a-z0-9_]{1,64}$/.test(feature)),
  );
};
