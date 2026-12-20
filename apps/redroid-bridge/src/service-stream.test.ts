import { createServer } from "node:http";
import { Duplex, PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import type { Phase4TicketGrant } from "@redroid/redroid-contract";
import type { PlatformTicketClient } from "./platform-client.js";
import type { ScrcpySession } from "./scrcpy-session.js";
import { bridgeStreamRuntime } from "./runtime-limits.js";
import {
  STREAM_CHANNEL_AUDIO,
  STREAM_CHANNEL_CONTROL,
  STREAM_CHANNEL_EVENT,
  STREAM_CHANNEL_VIDEO,
  StreamHub,
  encodeStreamFrame,
  parseStreamClosed,
} from "./service-stream.js";

const STREAM_KEY = "s".repeat(32);
const SERVICE_KEY = "k".repeat(32);
const SESSION_A = "00000000-0000-4000-8000-0000000000aa";
const SESSION_B = "00000000-0000-4000-8000-0000000000bb";

const grant = (
  overrides: Partial<Phase4TicketGrant> = {},
): Phase4TicketGrant => ({
  protocol: "redroid-control-v1",
  controlSessionId: SESSION_A,
  webSessionId: "00000000-0000-4000-8000-0000000000cc",
  userId: "00000000-0000-4000-8000-0000000000dd",
  authzVersion: 1,
  instanceId: "ins-1",
  serial: "127.0.0.1:5555",
  capabilities: ["screen", "input"],
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  correlationId: "corr-1",
  ...overrides,
});

const openBody = (controlSessionId = SESSION_A) => ({
  controlSessionId,
  ticket: "ticket-1",
  webSessionToken: "web-session-token-value-32chars-min",
  video: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
});

class FakeControl extends Duplex {
  readonly written: Buffer[] = [];
  _write(chunk: Buffer, _encoding: BufferEncoding, callback: () => void) {
    this.written.push(Buffer.from(chunk));
    callback();
  }
  _read() {}
}

class FakeScrcpy {
  readonly scid = "00a1b2c3";
  readonly audioEnabled = true;
  readonly sdk = 33;
  readonly video = new PassThrough();
  readonly audio = new PassThrough();
  readonly control = new FakeControl();
  closed = false;
  close = () => {
    this.closed = true;
    this.video.end();
    this.audio.end();
    this.control.end();
  };
}

const hubs: StreamHub[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  for (const hub of hubs.splice(0)) hub.closeAll();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

const fakePlatform = (
  overrides: Partial<PlatformTicketClient> = {},
): PlatformTicketClient =>
  ({
    consume: vi.fn(async (_ticket, sessionId) =>
      grant({ controlSessionId: sessionId }),
    ),
    validate: vi.fn(async () => true),
    audit: vi.fn(async () => undefined),
    ...overrides,
  }) as unknown as PlatformTicketClient;

const hubOf = (
  overrides: {
    enabled?: boolean;
    streamKey?: string;
    maxStreams?: number;
    platform?: PlatformTicketClient;
    openSession?: () => Promise<ScrcpySession>;
    sessions?: FakeScrcpy[];
    validateIntervalMs?: number;
  } = {},
) => {
  const sessions = overrides.sessions ?? [];
  const openSession =
    overrides.openSession ??
    (async () => {
      const session = new FakeScrcpy();
      sessions.push(session);
      return session as unknown as ScrcpySession;
    });
  const hub = new StreamHub({
    enabled: overrides.enabled ?? true,
    streamKey: overrides.streamKey ?? STREAM_KEY,
    maxStreams: overrides.maxStreams ?? 8,
    platform: overrides.platform ?? fakePlatform(),
    openSession,
    adbHost: "127.0.0.1",
    adbPort: 5038,
    validateIntervalMs: overrides.validateIntervalMs ?? 20,
  });
  hubs.push(hub);
  return { hub, sessions };
};

const jsonRequest = async (
  hub: StreamHub,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const { IncomingMessage } = await import("node:http");
  const { Readable } = await import("node:stream");
  const chunks = payload ? [Buffer.from(payload)] : [];
  const request = Object.assign(Readable.from(chunks), {
    method,
    url,
    headers: {
      "content-type": "application/json",
      "x-redroid-stream-key": STREAM_KEY,
      host: "127.0.0.1",
      ...headers,
    },
  }) as unknown as InstanceType<typeof IncomingMessage>;
  const chunksOut: Buffer[] = [];
  let status = 0;
  const response = {
    writeHead(code: number, _headers?: unknown) {
      status = code;
      return this;
    },
    end(value?: string | Buffer) {
      if (value)
        chunksOut.push(Buffer.isBuffer(value) ? value : Buffer.from(value));
    },
  };
  const handled = await hub.handleHttp(request, response as never);
  const raw = Buffer.concat(chunksOut).toString("utf8");
  return {
    handled,
    status,
    json: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
  };
};

describe("bridgeStreamRuntime", () => {
  it("keeps stream closed until the flag is explicitly true", () => {
    expect(bridgeStreamRuntime({})).toEqual({
      enabled: false,
      streamKey: "",
      maxStreams: 8,
    });
  });

  it("requires a 32-character stream key when enabled", () => {
    expect(() =>
      bridgeStreamRuntime({
        REDROID_BRIDGE_STREAM_ENABLED: "true",
        REDROID_BRIDGE_STREAM_KEY: "short",
      }),
    ).toThrow("REDROID_BRIDGE_STREAM_KEY");
  });
});

describe("service stream HTTP", () => {
  it("returns 404 when the stream switch is off", async () => {
    const { hub } = hubOf({ enabled: false });
    const reply = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    expect(reply.handled).toBe(true);
    expect(reply.status).toBe(404);
  });

  it("returns 401 when the stream key is wrong", async () => {
    const { hub } = hubOf();
    const reply = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
      { "x-redroid-stream-key": SERVICE_KEY },
    );
    expect(reply.status).toBe(401);
  });

  it("does not admit the service key through the stream door", async () => {
    const { hub } = hubOf();
    const reply = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
      {
        "x-redroid-stream-key": "",
        "x-redroid-bridge-key": SERVICE_KEY,
      },
    );
    expect(reply.status).toBe(401);
  });

  it("passes through 409 when the ticket was REPLAYED", async () => {
    const platform = fakePlatform({
      consume: vi.fn(async () => {
        throw Object.assign(new Error("replayed"), {
          code: "CONTROL_TICKET_REPLAYED",
          status: 409,
        });
      }),
    });
    const { hub } = hubOf({ platform });
    const reply = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    expect(reply.status).toBe(409);
    expect((reply.json.error as { code: string }).code).toBe(
      "CONTROL_TICKET_REPLAYED",
    );
  });

  it("returns 403 when the grant lacks input", async () => {
    const platform = fakePlatform({
      consume: vi.fn(async () => grant({ capabilities: ["screen"] })),
    });
    const { hub } = hubOf({ platform });
    const reply = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    expect(reply.status).toBe(403);
    expect((reply.json.error as { code: string }).code).toBe(
      "CAPABILITY_UNSUPPORTED",
    );
  });

  it("opens a stream and reports audio when scrcpy starts", async () => {
    const { hub } = hubOf();
    const reply = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    expect(reply.status).toBe(200);
    const data = reply.json.data as {
      streamId: string;
      audio: { enabled: boolean; sampleRate: number; channels: number };
    };
    expect(data.streamId).toMatch(/^bs_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(data.audio).toEqual({
      enabled: true,
      sampleRate: 48000,
      channels: 2,
    });
  });

  it("replaces the previous stream for the same controlSessionId", async () => {
    const sessions: FakeScrcpy[] = [];
    const { hub } = hubOf({ sessions });
    const first = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    const second = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((first.json.data as { streamId: string }).streamId).not.toBe(
      (second.json.data as { streamId: string }).streamId,
    );
    expect(sessions[0]?.closed).toBe(true);
    expect(sessions[1]?.closed).toBe(false);
  });

  it("rejects a tenth concurrent stream at the default max of 8", async () => {
    const { hub } = hubOf({ maxStreams: 8 });
    for (let i = 0; i < 8; i += 1) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      const reply = await jsonRequest(
        hub,
        "POST",
        "/bridge/v1/service/stream:open",
        openBody(id),
      );
      expect(reply.status).toBe(200);
    }
    const overflow = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(SESSION_B),
    );
    expect(overflow.status).toBe(503);
    expect((overflow.json.error as { code: string }).code).toBe(
      "STREAM_CAPACITY_EXHAUSTED",
    );
  });

  it("closes a session's stream on teardown (SR-T28, 03 §3.3)", async () => {
    const sessions: FakeScrcpy[] = [];
    const { hub } = hubOf({ sessions });
    const opened = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    expect(opened.status).toBe(200);
    const controlSessionId = (openBody() as { controlSessionId: string })
      .controlSessionId;
    expect(hub.closeSession("00000000-0000-4000-8000-00000000dead")).toBe(0);
    expect(hub.closeSession(controlSessionId)).toBe(1);
    expect(sessions[0]?.closed).toBe(true);
    expect(hub.closeSession(controlSessionId)).toBe(0);
  });

  it("returns 204 on delete and 404 for an unknown stream", async () => {
    const { hub } = hubOf();
    const opened = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(),
    );
    const streamId = (opened.json.data as { streamId: string }).streamId;
    const deleted = await jsonRequest(
      hub,
      "DELETE",
      `/bridge/v1/service/stream/${streamId}?reason=STREAM_CLOSED_BY_CLIENT`,
    );
    expect(deleted.status).toBe(204);
    const missing = await jsonRequest(
      hub,
      "DELETE",
      `/bridge/v1/service/stream/${streamId}?reason=STREAM_CLOSED_BY_CLIENT`,
    );
    expect(missing.status).toBe(404);
    expect((missing.json.error as { code: string }).code).toBe(
      "STREAM_NOT_FOUND",
    );
  });
});

describe("service stream websocket", () => {
  const listen = async (hub: StreamHub) => {
    const server = createServer((request, response) => {
      void hub.handleHttp(request, response);
    });
    hub.attach(server);
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    return address.port;
  };

  const openAndConnect = async (
    hub: StreamHub,
    sessions: FakeScrcpy[],
    controlSessionId = SESSION_A,
  ) => {
    const port = await listen(hub);
    const opened = await jsonRequest(
      hub,
      "POST",
      "/bridge/v1/service/stream:open",
      openBody(controlSessionId),
    );
    const streamId = (opened.json.data as { streamId: string }).streamId;
    const frames: Buffer[] = [];
    const client = new WebSocket(
      `ws://127.0.0.1:${port}/bridge/v1/service/stream/${streamId}`,
      ["redroid-stream-v1"],
      {
        headers: { "x-redroid-stream-key": STREAM_KEY },
      },
    );
    client.on("message", (data) => {
      frames.push(
        Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer),
      );
    });
    await new Promise<void>((resolve, reject) => {
      client.once("open", () => resolve());
      client.once("error", reject);
    });
    return { client, frames, streamId, session: sessions[0]!, port };
  };

  it("forwards video bytes after dummy on channel 0 and rejects an unknown channel", async () => {
    const sessions: FakeScrcpy[] = [];
    const { hub } = hubOf({ sessions });
    const { client, frames, session } = await openAndConnect(hub, sessions);
    session.video.write(Buffer.from("h264"));
    await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
    expect(frames[0]?.[0]).toBe(STREAM_CHANNEL_VIDEO);
    expect(frames[0]?.subarray(1).toString("ascii")).toBe("h264");
    client.send(encodeStreamFrame(0x03, Buffer.from("nope")));
    await vi.waitFor(() => expect(session.closed).toBe(true));
    expect(session.control.written).toEqual([]);
    client.close();
  });

  it("emits stream.closed and cleans scrcpy when revalidation fails", async () => {
    const platform = fakePlatform({
      validate: vi.fn(async () => false),
    });
    const sessions: FakeScrcpy[] = [];
    const { hub } = hubOf({ platform, sessions, validateIntervalMs: 20 });
    const { client, frames, session } = await openAndConnect(hub, sessions);
    await vi.waitFor(() => expect(session.closed).toBe(true));
    const closed = frames
      .filter((frame) => frame[0] === STREAM_CHANNEL_EVENT)
      .map((frame) => parseStreamClosed(frame.subarray(1)));
    expect(
      closed.some((event) => event.reason === "CONTROL_SESSION_REVOKED"),
    ).toBe(true);
    client.close();
  });

  it("closes the stream without an unhandled rejection when revalidation throws a non-Error", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const notAnError: unknown = { reason: "not an Error instance" };
      let validations = 0;
      const platform = fakePlatform({
        validate: async () => {
          validations += 1;
          throw notAnError;
        },
      });
      const sessions: FakeScrcpy[] = [];
      const { hub } = hubOf({ platform, sessions, validateIntervalMs: 20 });
      const { client, frames, session } = await openAndConnect(hub, sessions);
      await vi.waitFor(() => expect(session.closed).toBe(true));
      const closed = frames
        .filter((frame) => frame[0] === STREAM_CHANNEL_EVENT)
        .map((frame) => parseStreamClosed(frame.subarray(1)));
      expect(
        closed.some((event) => event.reason === "CONTROL_SESSION_REVOKED"),
      ).toBe(true);
      expect(validations).toBeGreaterThan(0);
      // Give a stray rejection a turn of the event loop to surface.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(rejections).toEqual([]);
      client.close();
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("audits open and close without text or clipboard content", async () => {
    const audits: Array<{
      action: string;
      metadata?: Record<string, unknown>;
    }> = [];
    const platform = fakePlatform({
      audit: vi.fn(async (_grant, input) => {
        audits.push(input);
      }),
    });
    const sessions: FakeScrcpy[] = [];
    const { hub } = hubOf({ platform, sessions });
    const { client, session, streamId } = await openAndConnect(hub, sessions);
    client.send(
      encodeStreamFrame(
        STREAM_CHANNEL_CONTROL,
        Buffer.from("SET_CLIPBOARD secret-text-must-not-be-audited"),
      ),
    );
    await vi.waitFor(() =>
      expect(session.control.written.length).toBeGreaterThan(0),
    );
    await jsonRequest(
      hub,
      "DELETE",
      `/bridge/v1/service/stream/${streamId}?reason=STREAM_CLOSED_BY_CLIENT`,
    );
    expect(audits.map((entry) => entry.action).sort()).toEqual([
      "stf.control.stream-close",
      "stf.control.stream-open",
    ]);
    const serialized = JSON.stringify(audits);
    expect(serialized).not.toContain("secret-text-must-not-be-audited");
    expect(serialized).not.toMatch(/clipboard|SET_CLIPBOARD/i);
    client.close();
  });
  it("survives a platform that rejects every audit", async () => {
    // LAN 2026-09-26: the platform 500'd both audits, and the unhandled
    // close-audit rejection exited the bridge on every stream attempt.
    // A plain async function, not vi.fn: the spy attaches .then() to record
    // results, which marks the rejection handled and hides the bug.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const actions: string[] = [];
      const platform = fakePlatform({
        audit: async (_grant, input) => {
          actions.push(input.action);
          throw Object.assign(new Error("Platform 拒绝控制通道"), {
            status: 500,
          });
        },
      });
      const sessions: FakeScrcpy[] = [];
      const { hub } = hubOf({ platform, sessions });
      const opened = await jsonRequest(
        hub,
        "POST",
        "/bridge/v1/service/stream:open",
        openBody(),
      );
      expect(opened.status).toBeGreaterThanOrEqual(500);
      await vi.waitFor(() => expect(sessions[0]?.closed).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(actions).toEqual([
        "stf.control.stream-open",
        "stf.control.stream-close",
      ]);
      expect(unhandled).toEqual([]);

      const again = await jsonRequest(
        hub,
        "POST",
        "/bridge/v1/service/stream:open",
        openBody(),
      );
      expect(again.status).toBeGreaterThanOrEqual(500);
      expect(sessions).toHaveLength(2);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("stream frame helpers", () => {
  it("keeps the mux header as a single channel byte", () => {
    const frame = encodeStreamFrame(STREAM_CHANNEL_AUDIO, Buffer.from("raw "));
    expect(frame[0]).toBe(STREAM_CHANNEL_AUDIO);
    expect(frame.subarray(1).toString("ascii")).toBe("raw ");
  });
});
