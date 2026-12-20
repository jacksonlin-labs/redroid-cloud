/**
 * Reverse port forwards (`adb reverse`) on a device: a connection to
 * `tcp:<devicePort>` inside the device is carried back to `tcp:<hostPort>` on
 * this host.
 *
 * After `host:transport:<serial>` and the service's own `OKAY`, adbd's reverse
 * handler answers a second `OKAY` (optionally followed by a length-prefixed
 * resolved port) or `FAIL` + reason — the same exchange `adb reverse` reads.
 * Only the bridge creates reverse forwards on 5038 (STF retirement invariant 4),
 * which is what makes `removeAll` at startup safe.
 */

import type { Socket } from "node:net";

import { openAdbService, type AdbServer } from "./adb-host.js";
import { readAdbStatus } from "./adb-shell.js";

const adbError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

const port = (value: number, name: string) => {
  if (!Number.isInteger(value) || value < 1 || value > 65_535)
    throw adbError("ADB_PROTOCOL_ERROR", `${name} out of range`);
  return value;
};

export interface ReverseForward {
  /** `tcp:<port>` inside the device. */
  remote: string;
  /** `tcp:<port>` on this host. */
  local: string;
}

/** Reads from `socket` until `parse` decides, or the peer goes away. */
const readUntil = <T>(
  socket: Socket,
  leftover: Buffer,
  parse: (
    buffered: Buffer,
    ended: boolean,
  ) => { done: false } | { done: true; value: T },
  timeoutMs: number,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let buffered = leftover;
    let settled = false;
    const timer = setTimeout(
      () => finish(adbError("ADB_UNAVAILABLE", "adb reverse timed out")),
      timeoutMs,
    );
    const finish = (error: Error | null, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("error", onError);
      socket.destroy();
      if (error) reject(error);
      else resolve(value as T);
    };
    const attempt = (ended: boolean) => {
      try {
        const result = parse(buffered, ended);
        if (result.done) finish(null, result.value);
        else if (ended)
          finish(adbError("ADB_UNAVAILABLE", "adb closed the connection"));
      } catch (error) {
        finish(error as Error);
      }
    };
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      attempt(false);
    };
    const onClose = () => attempt(true);
    const onError = (error: Error) =>
      finish(adbError("ADB_UNAVAILABLE", error.message));
    socket.on("data", onData);
    socket.on("close", onClose);
    socket.on("error", onError);
    attempt(false);
  });

/** The reverse handler's `OKAY` / `FAIL`; anything after it is ignored. */
const statusParser = (buffered: Buffer) => {
  const reply = readAdbStatus(buffered);
  if (reply.status === "pending") return { done: false as const };
  if (reply.status === "failed")
    throw adbError("STF_COMMAND_FAILED", reply.reason);
  return { done: true as const, value: undefined };
};

/** `xxxx` hex length + payload; `null` until complete. */
export const readLengthPrefixed = (buffered: Buffer): Buffer | null => {
  if (buffered.length < 4) return null;
  const hex = buffered.subarray(0, 4).toString("ascii");
  if (!/^[0-9a-fA-F]{4}$/.test(hex))
    throw adbError("ADB_PROTOCOL_ERROR", "malformed adb reply length");
  const length = Number.parseInt(hex, 16);
  if (buffered.length < 4 + length) return null;
  return buffered.subarray(4, 4 + length);
};

/** `<transport> <remote> <local>` per line, e.g. `host-19 tcp:8081 tcp:39001`. */
export const parseReverseList = (text: string): ReverseForward[] =>
  text
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 3)
    .map((parts) => ({
      remote: parts[parts.length - 2] as string,
      local: parts[parts.length - 1] as string,
    }));

export class AdbReverse {
  constructor(
    private readonly server: AdbServer,
    private readonly timeoutMs = 5_000,
  ) {}

  private async request<T>(
    serial: string,
    service: string,
    parse: (
      buffered: Buffer,
      ended: boolean,
    ) => { done: false } | { done: true; value: T },
  ): Promise<T> {
    const { socket, leftover } = await openAdbService({
      host: this.server.host,
      port: this.server.port,
      serial,
      service,
      ...(this.server.createSocket
        ? { createSocket: this.server.createSocket }
        : {}),
      ...(this.server.connectTimeoutMs !== undefined
        ? { connectTimeoutMs: this.server.connectTimeoutMs }
        : {}),
    });
    return readUntil(socket, leftover, parse, this.timeoutMs);
  }

  /** Fails if `devicePort` is already forwarded (`norebind`). */
  async create(
    serial: string,
    devicePort: number,
    hostPort: number,
  ): Promise<void> {
    return this.request(
      serial,
      `reverse:forward:norebind:tcp:${port(devicePort, "devicePort")};tcp:${port(hostPort, "hostPort")}`,
      statusParser,
    );
  }

  async remove(serial: string, devicePort: number): Promise<void> {
    return this.request(
      serial,
      `reverse:killforward:tcp:${port(devicePort, "devicePort")}`,
      statusParser,
    );
  }

  async removeAll(serial: string): Promise<void> {
    return this.request(serial, "reverse:killforward-all", statusParser);
  }

  async list(serial: string): Promise<ReverseForward[]> {
    return this.request<ReverseForward[]>(
      serial,
      "reverse:list-forward",
      (buffered) => {
        // Unlike forward / killforward, the list has no status of its own:
        // the length-prefixed text follows the service's OKAY directly.
        const reply = readLengthPrefixed(buffered);
        if (!reply) return { done: false };
        return { done: true, value: parseReverseList(reply.toString()) };
      },
    );
  }
}
