/**
 * Loopback stream door for stream-gateway.
 *
 * Auth is `x-redroid-stream-key` / `REDROID_BRIDGE_STREAM_KEY`, not the service
 * key. Tickets are still consumed and revalidated through the platform client.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";

import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import { isLoopbackAdbSerial } from "./adb-shell.js";
import type { PlatformTicketClient } from "./platform-client.js";
import {
  openScrcpySession,
  type OpenScrcpySessionOptions,
  type ScrcpySession,
  type ScrcpyVideoProfile,
} from "./scrcpy-session.js";

export const STREAM_CHANNEL_VIDEO = 0x00;
export const STREAM_CHANNEL_AUDIO = 0x01;
export const STREAM_CHANNEL_CONTROL = 0x02;
export const STREAM_CHANNEL_EVENT = 0x7f;
export const STREAM_SUBPROTOCOL = "redroid-stream-v1";
export const STREAM_KEY_HEADER = "x-redroid-stream-key";
export const STREAM_BACKPRESSURE_BYTES = 4 * 1024 * 1024;
export const STREAM_VALIDATE_INTERVAL_MS = 5_000;
export const STREAM_WS_IDLE_MS = 10_000;

const STREAM_OPEN_PATH = "/bridge/v1/service/stream:open";
const STREAM_ID_PATH = /^\/bridge\/v1\/service\/stream\/([^/]+)$/;
const STREAM_ID = /^bs_[0-9A-HJKMNP-TV-Z]{26}$/;
const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SESSION_ENDED_REASONS = new Set([
  "CONTROL_SESSION_RELEASED",
  "CONTROL_SESSION_REVOKED",
  "STREAM_CLOSED_BY_CLIENT",
  "DEVICE_UNAVAILABLE",
  "SCRCPY_EXITED",
  "BACKPRESSURE_LIMIT",
  "GATEWAY_SHUTDOWN",
]);

export type StreamClosedEvent = {
  type: "stream.closed";
  reason: string;
};

export type StreamHubOptions = {
  enabled: boolean;
  streamKey: string;
  maxStreams: number;
  platform: PlatformTicketClient;
  adbHost: string;
  adbPort: number;
  openSession?: (options: OpenScrcpySessionOptions) => Promise<ScrcpySession>;
  validateIntervalMs?: number;
  wsIdleMs?: number;
};

type LiveStream = {
  id: string;
  grant: Phase4TicketGrant;
  session: ScrcpySession;
  profile: ScrcpyVideoProfile;
  openedAt: number;
  controlFramesIn: number;
  controlFramesOut: number;
  socket: WebSocket | null;
  validateTimer: ReturnType<typeof setInterval> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
};

const fail = (code: string, message: string, status: number) =>
  Object.assign(new Error(message), { code, status });

export const encodeStreamFrame = (channel: number, payload: Buffer): Buffer =>
  Buffer.concat([Buffer.from([channel]), payload]);

export const parseStreamClosed = (payload: Buffer): StreamClosedEvent => {
  const parsed = JSON.parse(payload.toString("utf8")) as StreamClosedEvent;
  if (parsed.type !== "stream.closed" || typeof parsed.reason !== "string")
    throw new Error("stream.closed payload is not valid");
  return parsed;
};

export const newStreamId = (
  now = Date.now(),
  random = randomBytes(10),
): string => {
  let remaining = now;
  const time = Array.from({ length: 10 }, () => "0");
  for (let i = 9; i >= 0; i -= 1) {
    time[i] = CROCKFORD[remaining % 32]!;
    remaining = Math.floor(remaining / 32);
  }
  let acc = 0n;
  for (const byte of random) acc = (acc << 8n) | BigInt(byte);
  const entropy: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    entropy.unshift(CROCKFORD[Number(acc & 31n)]!);
    acc >>= 5n;
  }
  return `bs_${time.join("")}${entropy.join("")}`;
};

const streamKeyMatches = (presented: string, expected: string): boolean => {
  if (!expected || expected.length < 32 || presented.length === 0) return false;
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
};

const pathnameOf = (request: Pick<IncomingMessage, "url">): string =>
  new URL(request.url ?? "/", "http://bridge.internal").pathname;

const isStreamPath = (pathname: string): boolean =>
  pathname === STREAM_OPEN_PATH || STREAM_ID_PATH.test(pathname);

const reply = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
};

const replyError = (
  response: ServerResponse,
  status: number,
  code: string,
  message: string,
) => reply(response, status, { error: { code, message } });

const rejectUpgrade = (socket: Duplex, status: number, code: string) => {
  const reason =
    status === 401
      ? "Unauthorized"
      : status === 404
        ? "Not Found"
        : status === 503
          ? "Service Unavailable"
          : "Forbidden";
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      "Connection: close\r\nContent-Type: application/json\r\n\r\n" +
      JSON.stringify({ error: { code, message: "串流通道握手失败" } }),
  );
};

const readJsonObject = async (
  request: IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += value.length;
    if (size > maxBytes) throw fail("MESSAGE_TOO_LARGE", "请求体过大", 413);
    chunks.push(value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw fail("VALIDATION_FAILED", "请求体不是有效 JSON", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw fail("VALIDATION_FAILED", "请求体不是对象", 400);
  return parsed as Record<string, unknown>;
};

const requireSessionId = (value: unknown): string => {
  if (typeof value !== "string" || !SESSION_ID.test(value))
    throw fail("VALIDATION_FAILED", "controlSessionId 不是有效的 UUID", 400);
  return value.toLowerCase();
};

const requireTicket = (value: unknown): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096)
    throw fail("VALIDATION_FAILED", "ticket 无效", 400);
  return value;
};

const requireWebSessionToken = (value: unknown): string => {
  if (typeof value !== "string" || value.length < 32 || value.length > 256)
    throw fail("VALIDATION_FAILED", "webSessionToken 无效", 400);
  return value;
};

const toFrameBuffer = (data: RawData, isBinary: boolean): Buffer => {
  if (!isBinary) return Buffer.alloc(0);
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
};

const requireProfile = (value: unknown): ScrcpyVideoProfile => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw fail("VALIDATION_FAILED", "缺少 video profile", 400);
  const video = value as Record<string, unknown>;
  const maxSize = video.maxSize;
  const bitRate = video.bitRate;
  const maxFps = video.maxFps;
  if (
    !Number.isInteger(maxSize) ||
    !Number.isInteger(bitRate) ||
    !Number.isInteger(maxFps) ||
    (maxSize as number) <= 0 ||
    (bitRate as number) <= 0 ||
    (maxFps as number) <= 0
  )
    throw fail("VALIDATION_FAILED", "video profile 无效", 400);
  return {
    maxSize: maxSize as number,
    bitRate: bitRate as number,
    maxFps: maxFps as number,
  };
};

const endedReason = (value: string | null): string =>
  value && SESSION_ENDED_REASONS.has(value) ? value : "STREAM_CLOSED_BY_CLIENT";

const statusOf = (
  error: unknown,
): { status: number; code: string; message: string } => {
  const code =
    typeof (error as { code?: unknown })?.code === "string"
      ? (error as { code: string }).code
      : "INTERNAL_ERROR";
  const status =
    typeof (error as { status?: unknown })?.status === "number"
      ? (error as { status: number }).status
      : code === "CONTROL_TICKET_REPLAYED"
        ? 409
        : code === "CAPABILITY_UNSUPPORTED" || code === "ADB_TARGET_REJECTED"
          ? 403
          : code === "STREAM_CAPACITY_EXHAUSTED"
            ? 503
            : code === "STREAM_NOT_FOUND"
              ? 404
              : code === "STREAM_START_TIMEOUT"
                ? 504
                : code === "MESSAGE_TOO_LARGE"
                  ? 413
                  : code === "VALIDATION_FAILED"
                    ? 400
                    : 502;
  const message = error instanceof Error ? error.message : "串流门失败";
  return { status, code, message };
};

export class StreamHub {
  private readonly streams = new Map<string, LiveStream>();
  private readonly bySession = new Map<string, string>();
  private readonly wss: WebSocketServer;
  private readonly openSession: (
    options: OpenScrcpySessionOptions,
  ) => Promise<ScrcpySession>;
  private readonly validateIntervalMs: number;
  private readonly wsIdleMs: number;

  constructor(private readonly options: StreamHubOptions) {
    this.openSession = options.openSession ?? openScrcpySession;
    this.validateIntervalMs =
      options.validateIntervalMs ?? STREAM_VALIDATE_INTERVAL_MS;
    this.wsIdleMs = options.wsIdleMs ?? STREAM_WS_IDLE_MS;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: STREAM_BACKPRESSURE_BYTES,
      handleProtocols: (protocols) =>
        protocols.has(STREAM_SUBPROTOCOL) ? STREAM_SUBPROTOCOL : false,
    });
  }

  attach(server: Server): void {
    const emit = server.emit.bind(server);
    server.emit = ((event: string, ...args: unknown[]) => {
      if (event === "upgrade") {
        const request = args[0] as IncomingMessage;
        if (isStreamPath(pathnameOf(request))) {
          this.handleUpgrade(
            request,
            args[1] as Duplex,
            (args[2] as Buffer | undefined) ?? Buffer.alloc(0),
          );
          return true;
        }
      }
      return emit(event, ...args);
    }) as Server["emit"];
    // Node only emits `upgrade` when something is listening; wrapping emit
    // is not enough on its own. The listener is a no-op because the wrapper
    // already consumed stream paths before other handlers (phase4) see them.
    server.on("upgrade", () => undefined);
    server.on("close", () => this.closeAll("GATEWAY_SHUTDOWN"));
  }

  async handleHttp(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(request.url ?? "/", "http://bridge.internal");
    if (!isStreamPath(url.pathname)) return false;
    if (!this.options.enabled) {
      replyError(response, 404, "RESOURCE_NOT_VISIBLE", "串流门未启用");
      return true;
    }
    if (
      !streamKeyMatches(
        String(request.headers[STREAM_KEY_HEADER] ?? ""),
        this.options.streamKey,
      )
    ) {
      replyError(response, 401, "AUTH_REQUIRED", "串流鉴权失败");
      return true;
    }
    try {
      if (request.method === "POST" && url.pathname === STREAM_OPEN_PATH) {
        await this.openStream(request, response);
        return true;
      }
      const match = url.pathname.match(STREAM_ID_PATH);
      if (
        request.method === "DELETE" &&
        match?.[1] &&
        STREAM_ID.test(match[1])
      ) {
        this.deleteStream(match[1], url.searchParams.get("reason"), response);
        return true;
      }
      if (request.method === "GET" && match?.[1] && STREAM_ID.test(match[1])) {
        response.writeHead(426, {
          upgrade: "websocket",
          "content-type": "application/json; charset=utf-8",
        });
        response.end(
          JSON.stringify({
            error: {
              code: "PROTOCOL_MESSAGE_UNSUPPORTED",
              message: "需要 WebSocket",
            },
          }),
        );
        return true;
      }
      replyError(response, 404, "RESOURCE_NOT_VISIBLE", "内部路由不存在");
    } catch (error) {
      const mapped = statusOf(error);
      replyError(response, mapped.status, mapped.code, mapped.message);
    }
    return true;
  }

  /** Closes the session's stream, if any (03 §3.3 teardown); how many. */
  closeSession(
    controlSessionId: string,
    reason = "CONTROL_SESSION_RELEASED",
  ): number {
    const stream = this.streams.get(this.bySession.get(controlSessionId) ?? "");
    if (!stream) return 0;
    this.cleanup(stream, reason);
    return 1;
  }

  closeAll(reason = "GATEWAY_SHUTDOWN"): void {
    for (const stream of [...this.streams.values()])
      this.cleanup(stream, reason);
  }

  private admitUpgrade(
    request: IncomingMessage,
  ): LiveStream | { status: number; code: string } {
    if (!this.options.enabled)
      return { status: 404, code: "RESOURCE_NOT_VISIBLE" };
    if (
      !streamKeyMatches(
        String(request.headers[STREAM_KEY_HEADER] ?? ""),
        this.options.streamKey,
      )
    )
      return { status: 401, code: "AUTH_REQUIRED" };
    const match = pathnameOf(request).match(STREAM_ID_PATH);
    const stream =
      match?.[1] && STREAM_ID.test(match[1])
        ? this.streams.get(match[1])
        : undefined;
    if (!stream) return { status: 404, code: "STREAM_NOT_FOUND" };
    return stream;
  }

  private handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const admitted = this.admitUpgrade(request);
    if (!("id" in admitted)) {
      rejectUpgrade(socket, admitted.status, admitted.code);
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (client) => {
      this.bindSocket(admitted, client);
    });
  }

  private async openStream(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const body = await readJsonObject(request, 64 * 1024);
    const controlSessionId = requireSessionId(body.controlSessionId);
    const ticket = requireTicket(body.ticket);
    const webSessionToken = requireWebSessionToken(body.webSessionToken);
    const profile = requireProfile(body.video);
    const grant = await this.options.platform.consume(
      ticket,
      controlSessionId,
      webSessionToken,
    );
    const capabilities = new Set(grant.capabilities);
    if (!capabilities.has("screen") || !capabilities.has("input"))
      throw fail("CAPABILITY_UNSUPPORTED", "缺少 screen 或 input 能力", 403);
    if (!isLoopbackAdbSerial(grant.serial))
      throw fail(
        "ADB_TARGET_REJECTED",
        "serial is not a loopback adb endpoint",
        403,
      );
    const existingId = this.bySession.get(grant.controlSessionId);
    if (!existingId && this.streams.size >= this.options.maxStreams)
      throw fail("STREAM_CAPACITY_EXHAUSTED", "串流路数已满", 503);
    if (existingId) {
      const existing = this.streams.get(existingId);
      if (existing) this.cleanup(existing, "STREAM_CLOSED_BY_CLIENT");
    }
    let session: ScrcpySession;
    try {
      session = await this.openSession({
        host: this.options.adbHost,
        port: this.options.adbPort,
        serial: grant.serial,
        profile,
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "ADB_UNAVAILABLE" || code === "ADB_TARGET_REJECTED")
        throw fail(
          code === "ADB_UNAVAILABLE" ? "STREAM_START_TIMEOUT" : code,
          "scrcpy 启动失败",
          code === "ADB_UNAVAILABLE" ? 504 : 403,
        );
      throw error;
    }
    const stream: LiveStream = {
      id: newStreamId(),
      grant,
      session,
      profile,
      openedAt: Date.now(),
      controlFramesIn: 0,
      controlFramesOut: 0,
      socket: null,
      validateTimer: null,
      idleTimer: null,
      closed: false,
    };
    this.streams.set(stream.id, stream);
    this.bySession.set(grant.controlSessionId, stream.id);
    this.pipeSession(stream);
    this.armIdle(stream);
    session.video.once("close", () => this.cleanup(stream, "SCRCPY_EXITED"));
    session.video.once("error", () => this.cleanup(stream, "SCRCPY_EXITED"));
    try {
      await this.options.platform.audit(grant, {
        action: "stf.control.stream-open",
        result: "succeeded",
        metadata: {
          streamId: stream.id,
          maxSize: profile.maxSize,
          bitRate: profile.bitRate,
          maxFps: profile.maxFps,
          audioEnabled: session.audioEnabled,
        },
      });
    } catch (error) {
      this.cleanup(stream, "DEVICE_UNAVAILABLE");
      throw error;
    }
    reply(response, 200, {
      data: {
        streamId: stream.id,
        audio: {
          enabled: session.audioEnabled,
          sampleRate: 48000,
          channels: 2,
        },
      },
    });
  }

  private deleteStream(
    streamId: string,
    reason: string | null,
    response: ServerResponse,
  ): void {
    const stream = this.streams.get(streamId);
    if (!stream) {
      replyError(response, 404, "STREAM_NOT_FOUND", "串流不存在");
      return;
    }
    this.cleanup(stream, endedReason(reason));
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
  }

  private bindSocket(stream: LiveStream, socket: WebSocket): void {
    if (stream.closed) {
      socket.close();
      return;
    }
    if (stream.socket && stream.socket.readyState === WebSocket.OPEN)
      stream.socket.close();
    stream.socket = socket;
    this.clearIdle(stream);
    this.armValidate(stream);
    socket.on("message", (data, isBinary) => {
      this.onClientFrame(stream, data, isBinary);
    });
    socket.on("close", () => {
      if (stream.closed) return;
      if (stream.socket === socket) stream.socket = null;
      this.clearValidate(stream);
      this.armIdle(stream);
    });
    socket.on("error", () => {
      if (stream.closed) return;
      this.cleanup(stream, "DEVICE_UNAVAILABLE");
    });
  }

  private pipeSession(stream: LiveStream): void {
    const send = (channel: number, payload: Buffer) => {
      const socket = stream.socket;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > STREAM_BACKPRESSURE_BYTES) {
        this.cleanup(stream, "BACKPRESSURE_LIMIT");
        return;
      }
      socket.send(encodeStreamFrame(channel, payload), { binary: true });
    };
    stream.session.video.on("data", (chunk: Buffer) =>
      send(STREAM_CHANNEL_VIDEO, chunk),
    );
    stream.session.audio?.on("data", (chunk: Buffer) =>
      send(STREAM_CHANNEL_AUDIO, chunk),
    );
    stream.session.control.on("data", (chunk: Buffer) => {
      stream.controlFramesOut += 1;
      send(STREAM_CHANNEL_CONTROL, chunk);
    });
  }

  private onClientFrame(
    stream: LiveStream,
    data: RawData,
    isBinary: boolean,
  ): void {
    if (stream.closed) return;
    const frame = toFrameBuffer(data, isBinary);
    if (frame.length < 1 || frame[0] !== STREAM_CHANNEL_CONTROL) {
      this.cleanup(stream, "STREAM_CLOSED_BY_CLIENT");
      return;
    }
    const payload = frame.subarray(1);
    stream.controlFramesIn += 1;
    stream.session.control.write(payload);
  }

  private armValidate(stream: LiveStream): void {
    this.clearValidate(stream);
    stream.validateTimer = setInterval(() => {
      void this.revalidate(stream);
    }, this.validateIntervalMs);
  }

  private async revalidate(stream: LiveStream): Promise<void> {
    if (stream.closed) return;
    try {
      const ok = await this.options.platform.validate(stream.grant);
      if (!ok) this.cleanup(stream, "CONTROL_SESSION_REVOKED");
    } catch {
      // Whatever validate threw, the ticket can no longer be trusted and the
      // stream is closed. Rethrowing from here would reach the interval's
      // `void` as an unhandled rejection, which ends the whole bridge.
      this.cleanup(stream, "CONTROL_SESSION_REVOKED");
    }
  }

  private armIdle(stream: LiveStream): void {
    this.clearIdle(stream);
    stream.idleTimer = setTimeout(() => {
      this.cleanup(stream, "STREAM_CLOSED_BY_CLIENT");
    }, this.wsIdleMs);
  }

  private clearIdle(stream: LiveStream): void {
    if (!stream.idleTimer) return;
    clearTimeout(stream.idleTimer);
    stream.idleTimer = null;
  }

  private clearValidate(stream: LiveStream): void {
    if (!stream.validateTimer) return;
    clearInterval(stream.validateTimer);
    stream.validateTimer = null;
  }

  private cleanup(stream: LiveStream, reason: string): void {
    if (stream.closed) return;
    stream.closed = true;
    this.clearIdle(stream);
    this.clearValidate(stream);
    this.streams.delete(stream.id);
    if (this.bySession.get(stream.grant.controlSessionId) === stream.id)
      this.bySession.delete(stream.grant.controlSessionId);
    const socket = stream.socket;
    stream.socket = null;
    const closeSession = () => {
      stream.session.close();
    };
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(
        encodeStreamFrame(
          STREAM_CHANNEL_EVENT,
          Buffer.from(
            JSON.stringify({ type: "stream.closed", reason }),
            "utf8",
          ),
        ),
        { binary: true },
        () => {
          socket.close();
          closeSession();
        },
      );
    } else {
      closeSession();
    }
    // Best effort: after a release the grant no longer validates. A rejected
    // promise here is unhandled and takes the whole bridge down with it.
    this.options.platform
      .audit(stream.grant, {
        action: "stf.control.stream-close",
        result: "succeeded",
        metadata: {
          streamId: stream.id,
          durationMs: Date.now() - stream.openedAt,
          reason,
          controlFramesIn: stream.controlFramesIn,
          controlFramesOut: stream.controlFramesOut,
        },
      })
      .catch((error: unknown) => {
        process.stdout.write(
          `${JSON.stringify({
            event: "bridge.stream.audit-failed",
            streamId: stream.id,
            action: "stf.control.stream-close",
            error: error instanceof Error ? error.message : String(error),
          })}\n`,
        );
      });
  }
}
