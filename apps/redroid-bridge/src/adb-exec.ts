/**
 * One-shot command execution on a device through the local adb server.
 *
 * - `runShell` uses `shell,v2,raw:` when the device negotiated `shell_v2`, so
 *   stdout, stderr and the exit status arrive as separate frames; otherwise it
 *   falls back to `exec:` (stdout only, exit status unknown).
 * - `streamExec` is `exec:` as a binary-safe stream (logcat, screencap).
 *
 * Commands run as the shell user (uid 2000), which is what every result in
 * this bridge is judged against: `docker exec` runs as root and behaves
 * differently without reporting an error (AGENTS.md, mistake 1).
 */

import type { Socket } from "node:net";

import { deviceFeatures, openAdbService, type AdbServer } from "./adb-host.js";
import {
  SHELL_ID_EXIT,
  SHELL_ID_STDERR,
  SHELL_ID_STDOUT,
  ShellFrameDecoder,
} from "./adb-shell.js";

const adbError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/** The host protocol carries the service in 0xffff bytes; leave headroom. */
const MAX_COMMAND_BYTES = 16 * 1024;
/** How long a negotiated feature set is trusted before it is read again. */
const FEATURE_CACHE_MS = 60_000;

export interface RunShellOptions {
  timeoutMs: number;
  /** Per stream; output past it is dropped and `truncated` is set. */
  maxBytes: number;
  /** Which end of an over-long output survives. Default `head`. */
  keep?: "head" | "tail";
  signal?: AbortSignal;
}

export interface ShellResult {
  stdout: Buffer;
  stderr: Buffer;
  /** `null` when the device has no shell protocol v2. */
  exitCode: number | null;
  truncated: boolean;
}

export type StreamEnd = "eof" | "aborted";

const validateCommand = (command: string) => {
  if (
    command.length === 0 ||
    Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES ||
    command.includes("\0")
  )
    throw adbError("ADB_PROTOCOL_ERROR", "adb command rejected");
};

/** Collects at most `limit` bytes, keeping either the start or the end. */
class BoundedSink {
  private parts: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(
    private readonly limit: number,
    private readonly keep: "head" | "tail",
  ) {}

  push(chunk: Buffer) {
    if (chunk.length === 0) return;
    if (this.keep === "head") {
      const room = this.limit - this.size;
      if (room <= 0) {
        this.truncated = true;
        return;
      }
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      if (part.length < chunk.length) this.truncated = true;
      this.parts.push(Buffer.from(part));
      this.size += part.length;
      return;
    }
    this.parts.push(Buffer.from(chunk));
    this.size += chunk.length;
    if (this.size <= this.limit) return;
    this.truncated = true;
    const joined = Buffer.concat(this.parts);
    this.parts = [joined.subarray(joined.length - this.limit)];
    this.size = this.limit;
  }

  value(): Buffer {
    return Buffer.concat(this.parts);
  }
}

/**
 * Runs `socket` to completion, feeding every byte to `onChunk`. Resolves on
 * EOF; rejects on socket error, timeout or a throwing `onChunk`.
 */
const drain = (
  socket: Socket,
  leftover: Buffer,
  onChunk: (chunk: Buffer) => void,
  options: { timeoutMs?: number; signal?: AbortSignal },
): Promise<StreamEnd> =>
  new Promise<StreamEnd>((resolve, reject) => {
    let settled = false;
    const timer =
      options.timeoutMs === undefined
        ? null
        : setTimeout(
            () =>
              finish(adbError("SHELL_TIMEOUT", "adb command timed out"), null),
            options.timeoutMs,
          );
    const finish = (error: Error | null, end: StreamEnd | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("close", onEnd);
      socket.off("error", onError);
      options.signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      if (error) reject(error);
      else resolve(end ?? "eof");
    };
    const onData = (chunk: Buffer) => {
      try {
        onChunk(chunk);
      } catch (error) {
        finish(
          error instanceof Error
            ? error
            : adbError("ADB_PROTOCOL_ERROR", "adb stream rejected"),
          null,
        );
      }
    };
    const onEnd = () => finish(null, "eof");
    const onError = (error: Error) =>
      finish(adbError("ADB_UNAVAILABLE", error.message), null);
    const onAbort = () => finish(null, "aborted");
    if (options.signal?.aborted) {
      finish(null, "aborted");
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("close", onEnd);
    socket.on("error", onError);
    if (leftover.length > 0) onData(leftover);
  });

export class AdbExecutor {
  private readonly features = new Map<
    string,
    { at: number; value: Promise<ReadonlySet<string>> }
  >();

  constructor(
    private readonly server: AdbServer,
    private readonly now: () => number = Date.now,
  ) {}

  /** Cached `host-serial:<s>:features`; a failed read is not cached. */
  async featuresOf(serial: string): Promise<ReadonlySet<string>> {
    const cached = this.features.get(serial);
    if (cached && this.now() - cached.at < FEATURE_CACHE_MS)
      return cached.value;
    const value = deviceFeatures(this.server, serial);
    this.features.set(serial, { at: this.now(), value });
    try {
      return await value;
    } catch (error) {
      if (this.features.get(serial)?.value === value)
        this.features.delete(serial);
      throw error;
    }
  }

  private open(serial: string, service: string) {
    return openAdbService({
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
  }

  async runShell(
    serial: string,
    command: string,
    options: RunShellOptions,
  ): Promise<ShellResult> {
    validateCommand(command);
    if (options.signal?.aborted)
      throw adbError("TRANSFER_CANCELED", "adb command canceled");
    const keep = options.keep ?? "head";
    const stdout = new BoundedSink(options.maxBytes, keep);
    const stderr = new BoundedSink(options.maxBytes, keep);
    const shellV2 = (await this.featuresOf(serial)).has("shell_v2");
    const { socket, leftover } = await this.open(
      serial,
      shellV2 ? `shell,v2,raw:${command}` : `exec:${command}`,
    );
    let exitCode: number | null = null;
    const decoder = shellV2 ? new ShellFrameDecoder() : null;
    const end = await drain(
      socket,
      leftover,
      (chunk) => {
        if (!decoder) {
          stdout.push(chunk);
          return;
        }
        for (const frame of decoder.push(chunk)) {
          if (frame.id === SHELL_ID_STDOUT) stdout.push(frame.payload);
          else if (frame.id === SHELL_ID_STDERR) stderr.push(frame.payload);
          else if (frame.id === SHELL_ID_EXIT && frame.payload.length >= 1)
            exitCode = frame.payload.readUInt8(0);
        }
      },
      {
        timeoutMs: options.timeoutMs,
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    if (end === "aborted")
      throw adbError("TRANSFER_CANCELED", "adb command canceled");
    return {
      stdout: stdout.value(),
      stderr: stderr.value(),
      exitCode,
      truncated: stdout.truncated || stderr.truncated,
    };
  }

  /**
   * `exec:<command>` as a stream. Resolves `eof` when the device closes the
   * stream and `aborted` when `signal` fires; the socket is gone either way.
   */
  async streamExec(
    serial: string,
    command: string,
    onChunk: (chunk: Buffer) => void,
    signal: AbortSignal,
  ): Promise<StreamEnd> {
    validateCommand(command);
    if (signal.aborted) return "aborted";
    const { socket, leftover } = await this.open(serial, `exec:${command}`);
    return drain(socket, leftover, onChunk, { signal });
  }
}
