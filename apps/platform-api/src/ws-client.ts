/**
 * A minimal RFC 6455 WebSocket client, just enough for the MCP bridge device.
 *
 * The platform API does not depend on `ws`, and adding it would break the
 * deploy model (each release copies node_modules from the previous one, so a
 * new runtime dependency is simply absent) as well as the grain of this
 * codebase, which hand-rolls its JSON-RPC and its PNG encoder for the same
 * reason. Node 22's global WebSocket cannot carry the custom headers the bridge
 * service door needs, so the handshake is done over http.request instead, which
 * can.
 *
 * Scope is deliberately small: connect, send a few small text frames, read text
 * and close frames, answer pings. No binary, no fragmentation on send, and
 * received fragments are reassembled only far enough to serve one command's
 * reply.
 */

import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Socket } from "node:net";

type Listener = (...args: unknown[]) => void;

/** The surface mcp-bridge-device.ts uses; a test FakeSocket satisfies it too. */
export interface BridgeSocket {
  on(event: "open", cb: () => void): void;
  on(event: "message", cb: (data: Buffer) => void): void;
  on(event: "error", cb: (error: Error) => void): void;
  on(event: "close", cb: (code: number, reason: Buffer) => void): void;
  send(data: string): void;
  close(): void;
}

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

/** Client frames must be masked (RFC 6455 §5.3). */
function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i += 1)
    masked[i] = payload[i]! ^ mask[i % 4]!;

  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    // 32-bit length is plenty; a control message never approaches 4 GiB.
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(length, 6);
  }
  return Buffer.concat([header, mask, masked]);
}

/**
 * Pulls whole frames out of a rolling buffer. Server-to-client frames are never
 * masked. Returns the parsed frames and the unconsumed remainder.
 */
function drainFrames(
  buffer: Buffer,
): { frames: { opcode: number; payload: Buffer }[]; rest: Buffer } {
  const frames: { opcode: number; payload: Buffer }[] = [];
  let offset = 0;
  for (;;) {
    if (buffer.length - offset < 2) break;
    const first = buffer[offset]!;
    const second = buffer[offset + 1]!;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length - cursor < 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (buffer.length - cursor < 8) break;
      // Ignore the high 32 bits; frames here are small.
      length = buffer.readUInt32BE(cursor + 4);
      cursor += 8;
    }
    const maskKey = masked ? buffer.subarray(cursor, cursor + 4) : null;
    if (masked) cursor += 4;
    if (buffer.length - cursor < length) break;
    let payload = buffer.subarray(cursor, cursor + length);
    if (maskKey) {
      const unmasked = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i += 1)
        unmasked[i] = payload[i]! ^ maskKey[i % 4]!;
      payload = unmasked;
    }
    frames.push({ opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

export function connectWebSocket(
  url: string,
  protocols: string[],
  headers: Record<string, string>,
): BridgeSocket {
  const listeners: Record<string, Listener[]> = {
    open: [],
    message: [],
    error: [],
    close: [],
  };
  const emit = (event: string, ...args: unknown[]) => {
    for (const cb of listeners[event] ?? []) cb(...args);
  };

  const target = new URL(url);
  const secure = target.protocol === "wss:";
  const key = randomBytes(16).toString("base64");
  const expectedAccept = createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");

  let socket: Socket | null = null;
  let inbound: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let closed = false;
  let fragmentOpcode = 0;
  let fragment: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  const fail = (error: Error) => {
    if (closed) return;
    closed = true;
    emit("error", error);
    socket?.destroy();
  };

  const req = (secure ? httpsRequest : httpRequest)({
    hostname: target.hostname,
    port: target.port || (secure ? 443 : 80),
    path: `${target.pathname}${target.search}`,
    method: "GET",
    headers: {
      ...headers,
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Key": key,
      "Sec-WebSocket-Version": "13",
      ...(protocols.length > 0
        ? { "Sec-WebSocket-Protocol": protocols.join(", ") }
        : {}),
    },
    // Self-signed cert on the LAN gateway; the bridge is reached on loopback,
    // but keep this tolerant in case a deployment fronts it with TLS.
    ...(secure ? { rejectUnauthorized: false } : {}),
  });

  req.on("upgrade", (response, upgraded) => {
    if (
      (response.headers["sec-websocket-accept"] ?? "") !== expectedAccept
    ) {
      fail(new Error("bridge 握手 Sec-WebSocket-Accept 不匹配"));
      upgraded.destroy();
      return;
    }
    socket = upgraded;
    socket.on("data", (chunk: Buffer) => {
      inbound = Buffer.concat([inbound, chunk]);
      const { frames, rest } = drainFrames(inbound);
      inbound = rest;
      for (const frame of frames) {
        if (frame.opcode === OPCODE_PING) {
          socket?.write(encodeFrame(OPCODE_PONG, frame.payload));
          continue;
        }
        if (frame.opcode === OPCODE_CLOSE) {
          const code =
            frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
          const reason = frame.payload.subarray(2);
          if (!closed) {
            closed = true;
            emit("close", code, reason);
          }
          socket?.end();
          return;
        }
        // A single unfragmented text frame is the common case; reassemble only
        // if the server ever splits one.
        if (frame.opcode === OPCODE_TEXT || frame.opcode === 0x0) {
          if (frame.opcode === OPCODE_TEXT) {
            fragmentOpcode = OPCODE_TEXT;
            fragment = frame.payload;
          } else {
            fragment = Buffer.concat([fragment, frame.payload]);
          }
          emit("message", fragment);
        }
      }
    });
    socket.on("error", (error: Error) => fail(error));
    socket.on("close", () => {
      if (!closed) {
        closed = true;
        emit("close", 1006, Buffer.alloc(0));
      }
    });
    emit("open");
  });
  req.on("error", (error: Error) => fail(error));
  req.end();

  return {
    on(event: string, cb: Listener) {
      (listeners[event] ??= []).push(cb);
    },
    send(data: string) {
      socket?.write(encodeFrame(OPCODE_TEXT, Buffer.from(data, "utf8")));
    },
    close() {
      if (closed) {
        socket?.destroy();
        return;
      }
      closed = true;
      try {
        socket?.write(encodeFrame(OPCODE_CLOSE, Buffer.alloc(0)));
        socket?.end();
      } catch {
        socket?.destroy();
      }
    },
  } as BridgeSocket;
}
