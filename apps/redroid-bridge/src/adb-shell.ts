/**
 * Minimal ADB client for interactive shells.
 *
 * STF v3.7.9 only exposes one-shot `shell.command` transactions: no stdin, no
 * PTY. A real terminal therefore has to talk to the local adb server directly.
 * Only the host protocol and shell protocol v2 are implemented — enough to open
 * `shell,v2,pty` on an already-connected device — so no adb binary and no native
 * dependency is involved.
 *
 * Reference: AOSP `packages/modules/adb/OVERVIEW.TXT` and `shell_protocol.h`.
 */

import { connect as netConnect, type Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";

/** Frame ids from AOSP `ShellProtocol::Id`. */
export const SHELL_ID_STDIN = 0;
export const SHELL_ID_STDOUT = 1;
export const SHELL_ID_STDERR = 2;
export const SHELL_ID_EXIT = 3;
export const SHELL_ID_CLOSE_STDIN = 4;
export const SHELL_ID_WINDOW_SIZE_CHANGE = 5;

/**
 * A device that floods a malformed length would otherwise make the decoder
 * buffer without bound. Real frames are far below this.
 */
const MAX_FRAME_BYTES = 1024 * 1024;

export interface ShellFrame {
  id: number;
  payload: Buffer;
}

/**
 * The adb host protocol prefixes every request with its length as four hex
 * digits.
 */
export const adbHostMessage = (service: string): Buffer => {
  const payload = Buffer.from(service, "utf8");
  if (payload.length > 0xffff)
    throw Object.assign(new Error("adb service string too long"), {
      code: "ADB_PROTOCOL_ERROR",
    });
  return Buffer.concat([
    Buffer.from(payload.length.toString(16).padStart(4, "0"), "ascii"),
    payload,
  ]);
};

/**
 * The service string for an interactive PTY. An empty command after the colon
 * is what makes the device allocate a login shell rather than run one command.
 */
export const adbShellService = (term: string): string => {
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(term))
    throw Object.assign(new Error("unsupported TERM"), {
      code: "ADB_PROTOCOL_ERROR",
    });
  return `shell,v2,TERM=${term},pty:`;
};

/**
 * Only devices the Controller published through the local adb server are
 * reachable. `internal/stf/publisher.go` guarantees a published serial is the
 * loopback endpoint it connected, so anything else means the grant was tampered
 * with and must not become an outbound connection.
 */
export const isLoopbackAdbSerial = (serial: string): boolean => {
  const match = /^127\.0\.0\.1:(\d{1,5})$/.exec(serial);
  if (!match?.[1]) return false;
  const port = Number(match[1]);
  return port >= 1024 && port <= 65535;
};

export type AdbHandshakeResult =
  | { status: "pending" }
  | { status: "ok"; rest: Buffer }
  | { status: "failed"; reason: string };

/**
 * Reads one `OKAY` / `FAIL` reply out of a stream that may still be arriving.
 *
 * The reply can be coalesced with whatever the service writes next, so the
 * unconsumed remainder is handed back rather than dropped.
 */
export const readAdbStatus = (buffered: Buffer): AdbHandshakeResult => {
  if (buffered.length < 4) return { status: "pending" };
  const status = buffered.subarray(0, 4).toString("ascii");
  if (status === "OKAY") return { status: "ok", rest: buffered.subarray(4) };
  if (status !== "FAIL")
    return { status: "failed", reason: `unexpected adb status ${status}` };
  if (buffered.length < 8) return { status: "pending" };
  const length = Number.parseInt(buffered.subarray(4, 8).toString("ascii"), 16);
  if (!Number.isInteger(length))
    return { status: "failed", reason: "malformed adb failure length" };
  if (buffered.length < 8 + length) return { status: "pending" };
  return {
    status: "failed",
    reason: buffered.subarray(8, 8 + length).toString("utf8"),
  };
};

/** `[id:1][length:4 LE][payload]` */
export const encodeShellFrame = (id: number, payload: Buffer): Buffer => {
  const header = Buffer.alloc(5);
  header.writeUInt8(id, 0);
  header.writeUInt32LE(payload.length, 1);
  return Buffer.concat([header, payload]);
};

/**
 * AOSP sends `rows x cols , xpixels x ypixels` as a NUL-terminated ASCII
 * string. Pixel dimensions are unknown in a browser terminal and zero is what
 * adb itself sends when the terminal does not report them.
 */
export const windowSizeChangePayload = (rows: number, cols: number): Buffer =>
  Buffer.from(`${rows}x${cols},0x0\0`, "ascii");

/**
 * Reassembles shell protocol v2 frames from arbitrarily chunked TCP reads.
 *
 * A frame header can be split across reads, so the decoder keeps a carry buffer
 * and only yields frames once their payload is complete.
 */
export class ShellFrameDecoder {
  private carry: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): ShellFrame[] {
    this.carry =
      this.carry.length === 0 ? chunk : Buffer.concat([this.carry, chunk]);
    const frames: ShellFrame[] = [];
    while (this.carry.length >= 5) {
      const length = this.carry.readUInt32LE(1);
      if (length > MAX_FRAME_BYTES)
        throw Object.assign(new Error("adb shell frame too large"), {
          code: "ADB_PROTOCOL_ERROR",
        });
      if (this.carry.length < 5 + length) break;
      frames.push({
        id: this.carry.readUInt8(0),
        payload: this.carry.subarray(5, 5 + length),
      });
      this.carry = this.carry.subarray(5 + length);
    }
    return frames;
  }
}

export interface AdbPtySessionOptions {
  host: string;
  port: number;
  serial: string;
  rows: number;
  cols: number;
  term?: string;
  connectTimeoutMs?: number;
  /** Injectable so the handshake can be tested without a real adb server. */
  createSocket?: (port: number, host: string) => Socket;
}

export interface AdbPtyHandlers {
  onData: (text: string) => void;
  onExit: (exitCode: number) => void;
  onError: (code: string, detail: string) => void;
}

type Phase = "transport" | "service" | "stream" | "closed";

/**
 * One interactive shell on one device.
 *
 * The socket is driven as a small state machine: `host:transport:<serial>`,
 * then the shell service request, then framed traffic. Each step's `OKAY` may
 * arrive glued to the next step's bytes, so leftovers are always fed forward.
 */
export class AdbPtySession {
  private readonly socket: Socket;
  private readonly decoder = new ShellFrameDecoder();
  private readonly text = new StringDecoder("utf8");
  private handlers: AdbPtyHandlers | null = null;
  private buffered: Buffer = Buffer.alloc(0);
  private phase: Phase = "transport";
  private settled = false;

  private constructor(
    socket: Socket,
    private readonly options: AdbPtySessionOptions,
  ) {
    this.socket = socket;
  }

  /**
   * Resolves once the device has accepted the shell service, so a failed
   * handshake surfaces as a rejected open rather than a silent dead terminal.
   */
  static open(options: AdbPtySessionOptions): Promise<AdbPtySession> {
    if (!isLoopbackAdbSerial(options.serial))
      return Promise.reject(
        Object.assign(new Error("serial is not a loopback adb endpoint"), {
          code: "ADB_TARGET_REJECTED",
        }),
      );
    const create = options.createSocket ?? netConnect;
    const socket = create(options.port, options.host);
    const session = new AdbPtySession(socket, options);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.destroy();
        reject(
          Object.assign(new Error("adb handshake timed out"), {
            code: "ADB_UNAVAILABLE",
          }),
        );
      }, options.connectTimeoutMs ?? 5_000);
      const settle = (error: Error | null) => {
        if (session.settled) return;
        session.settled = true;
        clearTimeout(timer);
        if (error) {
          session.destroy();
          reject(error);
        } else resolve(session);
      };
      socket.setNoDelay(true);
      socket.on("connect", () => {
        socket.write(adbHostMessage(`host:transport:${options.serial}`));
      });
      socket.on("data", (chunk: Buffer) => session.receive(chunk, settle));
      socket.on("error", (error) =>
        settle(
          Object.assign(new Error(error.message), { code: "ADB_UNAVAILABLE" }),
        ),
      );
      socket.on("close", () => {
        settle(
          Object.assign(new Error("adb closed the connection"), {
            code: "ADB_UNAVAILABLE",
          }),
        );
        session.finish();
      });
    });
  }

  /** Attached after `open` resolves so no frame is delivered before setup. */
  listen(handlers: AdbPtyHandlers) {
    this.handlers = handlers;
    this.resize(this.options.rows, this.options.cols);
    // Frames that arrived alongside the handshake are replayed once the caller
    // is ready for them.
    if (this.buffered.length > 0) {
      const pending = this.buffered;
      this.buffered = Buffer.alloc(0);
      this.emitFrames(pending);
    }
  }

  private receive(chunk: Buffer, settle: (error: Error | null) => void) {
    if (this.phase === "stream") {
      if (this.handlers) this.emitFrames(chunk);
      else this.buffered = Buffer.concat([this.buffered, chunk]);
      return;
    }
    this.buffered = Buffer.concat([this.buffered, chunk]);
    const reply = readAdbStatus(this.buffered);
    if (reply.status === "pending") return;
    if (reply.status === "failed") {
      settle(
        Object.assign(new Error(reply.reason), { code: "ADB_TARGET_REJECTED" }),
      );
      return;
    }
    this.buffered = reply.rest;
    if (this.phase === "transport") {
      this.phase = "service";
      this.socket.write(
        adbHostMessage(adbShellService(this.options.term ?? "xterm-256color")),
      );
      // The service reply may already be sitting in the leftover bytes.
      if (this.buffered.length > 0) {
        const pending = this.buffered;
        this.buffered = Buffer.alloc(0);
        this.receive(pending, settle);
      }
      return;
    }
    this.phase = "stream";
    settle(null);
  }

  private emitFrames(chunk: Buffer) {
    const handlers = this.handlers;
    if (!handlers) return;
    let frames: ShellFrame[];
    try {
      frames = this.decoder.push(chunk);
    } catch (error) {
      handlers.onError(
        "ADB_PROTOCOL_ERROR",
        error instanceof Error ? error.message : "malformed adb frame",
      );
      this.destroy();
      return;
    }
    for (const frame of frames) {
      if (frame.id === SHELL_ID_STDOUT || frame.id === SHELL_ID_STDERR) {
        // A multi-byte character can straddle two frames, so decoding is
        // stateful rather than per-frame.
        const text = this.text.write(frame.payload);
        if (text) handlers.onData(text);
      } else if (frame.id === SHELL_ID_EXIT) {
        handlers.onExit(
          frame.payload.length > 0 ? frame.payload.readUInt8(0) : 0,
        );
        this.destroy();
        return;
      }
    }
  }

  write(data: string) {
    if (this.phase !== "stream") return;
    this.socket.write(
      encodeShellFrame(SHELL_ID_STDIN, Buffer.from(data, "utf8")),
    );
  }

  resize(rows: number, cols: number) {
    if (this.phase !== "stream") return;
    this.socket.write(
      encodeShellFrame(
        SHELL_ID_WINDOW_SIZE_CHANGE,
        windowSizeChangePayload(rows, cols),
      ),
    );
  }

  /** Stops reading so TCP back-pressure reaches the process on the device. */
  pause() {
    this.socket.pause();
  }

  resume() {
    this.socket.resume();
  }

  get paused() {
    return this.socket.isPaused();
  }

  private finish() {
    const tail = this.text.end();
    if (tail && this.handlers) this.handlers.onData(tail);
    this.handlers = null;
  }

  destroy() {
    if (this.phase === "stream") {
      this.socket.write(
        encodeShellFrame(SHELL_ID_CLOSE_STDIN, Buffer.alloc(0)),
      );
    }
    this.phase = "closed";
    this.socket.destroy();
  }
}

export interface AdbExecOutOptions {
  host: string;
  port: number;
  serial: string;
  command: string;
  maxBytes: number;
  connectTimeoutMs?: number;
  /** Injectable so the exchange can be tested without a real adb server. */
  createSocket?: (port: number, host: string) => Socket;
}

const execError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/**
 * `adb exec-out` — host protocol `exec:<command>`, then raw stdout until the
 * socket closes. Used for `screencap -p` so the PNG never shares a 64 KiB
 * control frame.
 */
export const adbExecOut = async (
  options: AdbExecOutOptions,
): Promise<Buffer> => {
  if (!isLoopbackAdbSerial(options.serial))
    throw execError(
      "ADB_TARGET_REJECTED",
      "serial is not a loopback adb endpoint",
    );
  if (
    options.command.length === 0 ||
    options.command.length > 256 ||
    /[\0\r\n]/.test(options.command)
  )
    throw execError("ADB_PROTOCOL_ERROR", "exec-out command rejected");
  const create = options.createSocket ?? netConnect;
  const socket = create(options.port, options.host);
  socket.setNoDelay(true);
  const chunks: Buffer[] = [];
  let size = 0;
  let buffered: Buffer = Buffer.alloc(0);
  let phase: "transport" | "service" | "stdout" = "transport";
  let settled = false;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(execError("ADB_UNAVAILABLE", "adb connect timed out")),
        options.connectTimeoutMs ?? 5_000,
      );
      const finish = (error: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off("data", onData);
        socket.off("error", onError);
        socket.off("close", onClose);
        if (error) reject(error);
        else resolve();
      };
      const onError = (error: Error) =>
        finish(execError("ADB_UNAVAILABLE", error.message));
      const onClose = () => {
        if (phase === "stdout") finish(null);
        else finish(execError("ADB_UNAVAILABLE", "adb closed the connection"));
      };
      const onData = (chunk: Buffer) => {
        if (phase === "stdout") {
          size += chunk.length;
          if (size > options.maxBytes) {
            finish(
              execError("CONTENT_TOO_LARGE", "exec-out payload too large"),
            );
            return;
          }
          chunks.push(chunk);
          return;
        }
        buffered = Buffer.concat([buffered, chunk]);
        const reply = readAdbStatus(buffered);
        if (reply.status === "pending") return;
        if (reply.status === "failed") {
          finish(execError("ADB_TARGET_REJECTED", reply.reason));
          return;
        }
        buffered = reply.rest;
        if (phase === "transport") {
          phase = "service";
          socket.write(adbHostMessage(`exec:${options.command}`));
          if (buffered.length > 0) onData(Buffer.alloc(0));
          return;
        }
        phase = "stdout";
        if (buffered.length > 0) {
          const leftover = buffered;
          buffered = Buffer.alloc(0);
          onData(leftover);
        }
      };
      socket.on("data", onData);
      socket.on("error", onError);
      socket.on("close", onClose);
      if (socket.connecting) {
        socket.once("connect", () => {
          socket.write(adbHostMessage(`host:transport:${options.serial}`));
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(execError("ADB_UNAVAILABLE", error.message));
        });
      } else {
        socket.write(adbHostMessage(`host:transport:${options.serial}`));
      }
    });
    return Buffer.concat(chunks);
  } finally {
    socket.destroy();
  }
};
