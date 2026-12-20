import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { Socket } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  phase4ServerMessageSchema,
  type Phase4ClientMessage,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import type { AdbExecutor } from "./adb-exec.js";
import { ACK_DEFERRED, type DeviceChannel } from "./device-backend.js";
import {
  encodeScreenFrame,
  FRAME_V2,
  NativeScreen,
  parseScreenInfo,
  type NativeScreenOptions,
} from "./native-screen.js";
import {
  CONTROL,
  getClipboard,
  injectKeycode,
  injectText,
  injectTouch,
  setClipboard,
  VideoDemuxer,
  type VideoEvent,
} from "./scrcpy-protocol.js";
import type { ScrcpyControlSession, ScrcpySession } from "./scrcpy-session.js";

type Packet = Extract<VideoEvent, { kind: "packet" }>;

/** The real packets of the LAN capture: one config, then keyframes and P-frames. */
const capture = (() => {
  const events = new VideoDemuxer().push(
    readFileSync(
      new URL(
        "../../../protocol/scrcpy-4.1/fixtures/video-h264-standard.bin",
        import.meta.url,
      ),
    ),
  );
  const packets = events.filter(
    (event): event is Packet => event.kind === "packet",
  );
  const config = packets.find((packet) => packet.config)!;
  const key = packets.find((packet) => !packet.config && packet.key)!;
  const frames = packets.filter((packet) => !packet.config && !packet.key);
  return { config, key, frames };
})();

/** The scrcpy wire bytes of one packet or session meta. */
const wire = {
  codec: () => Buffer.from("h264", "ascii"),
  session: (width: number, height: number) => {
    const header = Buffer.alloc(12);
    header.writeBigUInt64BE((1n << 63n) | BigInt(width), 0);
    header.writeUInt32BE(height, 8);
    return header;
  },
  packet: (packet: Packet) => {
    const header = Buffer.alloc(12);
    const flags =
      (packet.config ? 1n << 62n : 0n) | (packet.key ? 1n << 61n : 0n);
    header.writeBigUInt64BE(flags | packet.pts, 0);
    header.writeUInt32BE(packet.data.length, 8);
    return Buffer.concat([header, packet.data]);
  },
};

class FakeSocket extends EventEmitter {
  readonly written: Buffer[] = [];
  write(chunk: Buffer) {
    this.written.push(Buffer.from(chunk));
    return true;
  }
}

const fakeSession = () => {
  const video = new FakeSocket();
  const control = new FakeSocket();
  let closed = 0;
  const session = {
    scid: "00a1b2c3",
    audioEnabled: false,
    sdk: 34,
    video: video as unknown as Socket,
    audio: null,
    control: control as unknown as Socket,
    close: () => {
      closed += 1;
    },
  } as ScrcpySession;
  return {
    session,
    video,
    control,
    closed: () => closed,
    resets: () =>
      control.written.filter(
        (chunk) => chunk.length === 1 && chunk[0] === CONTROL.RESET_VIDEO,
      ).length,
  };
};

/** Just enough PNG for pngSize(): signature and IHDR width/height. */
const fakePng = (width: number, height: number) => {
  const png = Buffer.alloc(33);
  png.writeUInt32BE(0x89504e47, 0);
  png.writeUInt32BE(0x0d0a1a0a, 4);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
};

const grant = {
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  serial: "127.0.0.1:56000",
} as unknown as Phase4TicketGrant;

const setup = (
  openSession?: (options: unknown) => Promise<ScrcpySession>,
  overrides: Partial<NativeScreenOptions> = {},
) => {
  const fake = fakeSession();
  const binaries: Buffer[] = [];
  const events: Array<{ type: string; payload: unknown }> = [];
  const replies: unknown[] = [];
  const failures: unknown[] = [];
  const metrics: Array<Readonly<Record<string, unknown>>> = [];
  const closes: Array<[number, string]> = [];
  let buffered = 0;
  const opens: unknown[] = [];
  const controlOpens: unknown[] = [];
  const shellCommands: string[] = [];
  const shellOutput = { value: "" };
  const audits: Array<{ action: string; metadata?: unknown }> = [];
  const controlOnly = fakeSession();
  const controlSession = {
    ...controlOnly.session,
    scid: "00c0ffee",
    video: null,
  } as ScrcpyControlSession;
  const channel = {
    grant,
    emit: (type: string, payload: unknown) => {
      phase4ServerMessageSchema.parse({ version: 1, type, payload });
      events.push({ type, payload });
    },
    sendBinary: (frame: Buffer) => {
      binaries.push(frame);
      return true;
    },
    bufferedAmount: () => buffered,
    audit: async (action: string, metadata?: unknown) => {
      audits.push({ action, metadata });
    },
    metrics: (entry: Readonly<Record<string, unknown>>) => metrics.push(entry),
    signal: new AbortController().signal,
    reply: (_message: Phase4ClientMessage, payload?: unknown) =>
      replies.push(payload),
    fail: (_message: Phase4ClientMessage, error: unknown) =>
      failures.push(error),
    close: (code: number, reason: string) => closes.push([code, reason]),
  } as unknown as DeviceChannel;
  const screen = new NativeScreen(channel, {
    adb: { host: "127.0.0.1", port: 5038 },
    profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
    openSession: async (options) => {
      opens.push(options);
      return openSession ? openSession(options) : fake.session;
    },
    openControlSession: async (options) => {
      controlOpens.push(options);
      return controlSession;
    },
    clipboardTimeoutMs: 5_000,
    ...overrides,
    executor: {
      runShell: async (_serial: string, command: string) => {
        shellCommands.push(command);
        return {
          stdout:
            command === "screencap -p"
              ? fakePng(576, 1280)
              : Buffer.from(shellOutput.value),
          stderr: Buffer.alloc(0),
          exitCode: 0,
          truncated: false,
        };
      },
    } as unknown as AdbExecutor,
  });
  const configure = (enabled: boolean, format = "video/h264") =>
    screen.handle({
      version: 1,
      id: "msg_screen_000001",
      sequence: 1,
      type: "screen.configure",
      payload: { enabled, width: 720, height: 1280, format },
    } as Phase4ClientMessage);
  const feed = (...chunks: Buffer[]) => {
    for (const chunk of chunks) fake.video.emit("data", chunk);
  };
  /** Forwarded packets, decoded from the v2 header: C config, K key, P other. */
  const forwarded = () =>
    binaries.map((frame) =>
      frame[1]! & 0x01 ? "C" : frame[1]! & 0x02 ? "K" : "P",
    );
  const send = (type: string, payload: Record<string, unknown>) =>
    screen.handle({
      version: 1,
      id: "msg_input_000001",
      sequence: 2,
      type,
      payload,
    } as Phase4ClientMessage);
  return {
    fake,
    controlOnly,
    controlOpens,
    shellCommands,
    shellOutput,
    audits,
    send,
    screen,
    configure,
    feed,
    forwarded,
    binaries,
    events,
    replies,
    failures,
    metrics,
    closes,
    opens,
    setBuffered: (value: number) => {
      buffered = value;
    },
  };
};

/** Configures h264 and waits for the deferred ack. */
const started = async () => {
  const t = setup();
  expect(await t.configure(true)).toBe(ACK_DEFERRED);
  await vi.waitFor(() => expect(t.replies).toHaveLength(1));
  t.feed(wire.codec(), wire.session(576, 1280));
  return t;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("native screen", () => {
  it("parses wm size (override first) and the user rotation", () => {
    expect(
      parseScreenInfo("Physical size: 1080x2400\nOverride size: 720x1600\n3\n"),
    ).toEqual({ width: 720, height: 1600, rotation: 270 });
    expect(parseScreenInfo("Physical size: 1080x2400\nnull\n")).toEqual({
      width: 1080,
      height: 2400,
      rotation: 0,
    });
    expect(parseScreenInfo("no display\n")).toBeNull();
  });

  it("encodes binary frame v2 as 03 §5 lays it out", () => {
    const frame = encodeScreenFrame(
      { config: false, key: true, pts: 0x0102030405n, data: Buffer.from([9]) },
      576,
      1280,
    );
    expect(frame.subarray(0, 20).toString("hex")).toBe(
      "02020000" + "00000240" + "00000500" + "0000000102030405",
    );
    expect(frame[20]).toBe(9);
  });

  it("starts scrcpy without audio on the first enable and acks with the format once it runs", async () => {
    const t = await started();
    expect(t.opens).toHaveLength(1);
    expect(t.opens[0]).toMatchObject({
      serial: "127.0.0.1:56000",
      audio: false,
      clipboardAutosync: false,
      profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
    });
    expect(t.replies).toEqual([{ format: "video/h264" }]);
    expect(t.events).toContainEqual({
      type: "screen.control",
      payload: { state: "started", width: 576, height: 1280, mode: "video" },
    });
  });

  it("refuses image/jpeg, which the native screen does not offer", async () => {
    const t = setup();
    await expect(t.configure(true, "image/jpeg")).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
    expect(t.opens).toEqual([]);
  });

  it("forwards nothing but config before the first keyframe, then everything", async () => {
    const t = await started();
    t.feed(
      wire.packet(capture.config),
      wire.packet(capture.frames[0]!),
      wire.packet(capture.frames[1]!),
      wire.packet(capture.key),
      wire.packet(capture.frames[2]!),
    );
    expect(t.forwarded()).toEqual(["C", "K", "P"]);
    const key = t.binaries[1]!;
    expect(key[0]).toBe(FRAME_V2);
    expect(key.readUInt32BE(4)).toBe(576);
    expect(key.readUInt32BE(8)).toBe(1280);
    expect(key.readBigUInt64BE(12)).toBe(capture.key.pts);
    expect(key.subarray(20).equals(capture.key.data)).toBe(true);
    expect(t.metrics).toContainEqual(
      expect.objectContaining({
        event: "bridge.screen.first-frame",
        backend: "native",
        format: "video/h264",
      }),
    );
  });

  it("under backpressure drops only until the next keyframe, and never config", async () => {
    const t = await started();
    t.feed(wire.packet(capture.config), wire.packet(capture.key));
    t.setBuffered(2 * 1024 * 1024);
    t.feed(
      wire.packet(capture.frames[0]!),
      wire.packet(capture.config),
      wire.packet(capture.frames[1]!),
    );
    t.setBuffered(0);
    // Still waiting for a keyframe although the socket drained.
    t.feed(wire.packet(capture.frames[2]!));
    t.feed(wire.packet(capture.key), wire.packet(capture.frames[3]!));
    expect(t.forwarded()).toEqual(["C", "K", "C", "K", "P"]);
    expect(t.screen.stats().droppedFrames).toBe(3);
  });

  it("asks for a keyframe after 2 s of dropping, at most once a second", async () => {
    const t = await started();
    t.feed(wire.packet(capture.config), wire.packet(capture.key));
    t.setBuffered(2 * 1024 * 1024);
    t.feed(wire.packet(capture.frames[0]!));
    vi.advanceTimersByTime(1_900);
    t.feed(wire.packet(capture.frames[1]!));
    expect(t.fake.resets()).toBe(0);
    vi.advanceTimersByTime(200);
    t.feed(wire.packet(capture.frames[2]!));
    expect(t.fake.resets()).toBe(1);
    vi.advanceTimersByTime(500);
    t.feed(wire.packet(capture.frames[3]!));
    expect(t.fake.resets()).toBe(1);
    vi.advanceTimersByTime(600);
    t.feed(wire.packet(capture.frames[4]!));
    expect(t.fake.resets()).toBe(2);
    expect(t.closes).toEqual([]);
  });

  it("closes a consumer that stays backed up for 10 s with 4013", async () => {
    const t = await started();
    t.feed(wire.packet(capture.config), wire.packet(capture.key));
    t.setBuffered(2 * 1024 * 1024);
    t.feed(wire.packet(capture.frames[0]!));
    vi.advanceTimersByTime(10_000);
    t.feed(wire.packet(capture.frames[1]!));
    expect(t.closes).toEqual([[4013, "slow_consumer"]]);
  });

  it("stops forwarding on enabled:false and asks for a keyframe when enabled again", async () => {
    const t = await started();
    t.feed(wire.packet(capture.config), wire.packet(capture.key));
    expect(await t.configure(false)).toEqual({ format: "video/h264" });
    t.feed(wire.packet(capture.frames[0]!), wire.packet(capture.key));
    expect(t.forwarded()).toEqual(["C", "K"]);
    expect(t.fake.resets()).toBe(0);
    expect(await t.configure(true)).toEqual({ format: "video/h264" });
    expect(t.fake.resets()).toBe(1);
    expect(t.opens).toHaveLength(1);
    // The cached config goes ahead of the first keyframe after the resume.
    t.feed(wire.packet(capture.frames[1]!), wire.packet(capture.key));
    expect(t.forwarded()).toEqual(["C", "K", "C", "K"]);
  });

  it("does not restart for a size-only change", async () => {
    const t = await started();
    expect(await t.configure(true)).toEqual({ format: "video/h264" });
    expect(t.opens).toHaveLength(1);
    expect(t.fake.resets()).toBe(0);
  });

  it("closes the scrcpy session when the channel closes", async () => {
    const t = await started();
    await t.screen.close("session-closed");
    expect(t.fake.closed()).toBe(1);
    await t.screen.close("again");
    expect(t.fake.closed()).toBe(1);
  });

  it("degrades when the video socket ends, instead of reporting a disconnect", async () => {
    const t = await started();
    t.fake.video.emit("close");
    expect(t.events).toContainEqual({
      type: "screen.error",
      payload: { code: "SCREEN_ENCODER_UNAVAILABLE", retryable: true },
    });
    expect(t.events).not.toContainEqual(
      expect.objectContaining({ type: "screen.disconnected" }),
    );
    expect(t.fake.closed()).toBe(1);
    await t.screen.close("test");
  });

  it("fails the deferred configure when scrcpy cannot start", async () => {
    const t = setup(async () => {
      throw Object.assign(new Error("no adb"), { code: "ADB_UNAVAILABLE" });
    });
    expect(await t.configure(true)).toBe(ACK_DEFERRED);
    await vi.waitFor(() => expect(t.failures).toHaveLength(1));
    expect(t.failures[0]).toMatchObject({ code: "ADB_UNAVAILABLE" });
    expect(t.replies).toEqual([]);
  });

  it("reports frames per interval with the native backend fields", async () => {
    const t = await started();
    t.feed(
      wire.packet(capture.config),
      wire.packet(capture.key),
      wire.packet(capture.frames[0]!),
    );
    vi.advanceTimersByTime(10_000);
    expect(t.metrics).toContainEqual(
      expect.objectContaining({
        event: "bridge.screen.interval",
        fps: 0.2,
        droppedFrames: 0,
        mode: "video",
        backend: "native",
      }),
    );
  });
});

/** A device → bridge message on the scrcpy control socket. */
const device = {
  clipboard: (text: string) => {
    const bytes = Buffer.from(text, "utf8");
    const header = Buffer.alloc(5);
    header[0] = 0;
    header.writeUInt32BE(bytes.length, 1);
    return Buffer.concat([header, bytes]);
  },
  ack: (sequence: bigint) => {
    const frame = Buffer.alloc(9);
    frame[0] = 1;
    frame.writeBigUInt64BE(sequence, 1);
    return frame;
  },
};

describe("native input (SR-T19)", () => {
  it("refuses touches without a video session", async () => {
    const t = setup();
    await expect(
      t.send("input.touch", {
        action: "down",
        contact: 0,
        x: 0.5,
        y: 0.5,
        pressure: 0.5,
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
    // A key opens a session without video; touches still need video.
    await t.send("input.key", { key: "home", action: "press" });
    await expect(
      t.send("input.touch", {
        action: "down",
        contact: 0,
        x: 0.5,
        y: 0.5,
        pressure: 0.5,
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
  });

  it("maps a touch onto the current video size, lifting with zero pressure", async () => {
    const t = await started();
    await t.send("input.touch", {
      action: "down",
      contact: 2,
      x: 0.5,
      y: 0.25,
      pressure: 0.5,
    });
    await t.send("input.touch", {
      action: "move",
      contact: 2,
      x: 1,
      y: 1,
      pressure: 0.5,
    });
    await t.send("input.touch", {
      action: "up",
      contact: 2,
      x: 1,
      y: 1,
      pressure: 0.5,
    });
    expect(t.fake.control.written).toEqual([
      injectTouch(0, 2n, 288, 320, 576, 1280, 0.5),
      injectTouch(2, 2n, 575, 1279, 576, 1280, 0.5),
      injectTouch(1, 2n, 575, 1279, 576, 1280, 0),
    ]);
  });

  it("uses the new size once the device rotates", async () => {
    const t = await started();
    t.feed(wire.session(1280, 576));
    await t.send("input.touch", {
      action: "down",
      contact: 0,
      x: 1,
      y: 1,
      pressure: 1,
    });
    expect(t.fake.control.written.at(-1)).toEqual(
      injectTouch(0, 0n, 1279, 575, 1280, 576, 1),
    );
    expect(t.events).toContainEqual({
      type: "screen.control",
      payload: { state: "updated", width: 1280, height: 576, mode: "video" },
    });
  });

  it("treats cancel as up and refuses a move for a contact that is not down", async () => {
    const t = await started();
    await expect(
      t.send("input.touch", {
        action: "move",
        contact: 1,
        x: 0,
        y: 0,
        pressure: 0.5,
      }),
    ).rejects.toMatchObject({ code: "SEQUENCE_REPLAYED" });
    await t.send("input.touch", {
      action: "down",
      contact: 1,
      x: 0,
      y: 0,
      pressure: 0.5,
    });
    await t.send("input.touch", {
      action: "cancel",
      contact: 1,
      x: 0,
      y: 0,
      pressure: 0.5,
    });
    expect(t.fake.control.written.at(-1)).toEqual(
      injectTouch(1, 1n, 0, 0, 576, 1280, 0),
    );
    await expect(
      t.send("input.touch", {
        action: "up",
        contact: 1,
        x: 0,
        y: 0,
        pressure: 0.5,
      }),
    ).rejects.toMatchObject({ code: "SEQUENCE_REPLAYED" });
  });

  it("lifts every pressed contact before closing the session", async () => {
    const t = await started();
    await t.send("input.touch", {
      action: "down",
      contact: 0,
      x: 0,
      y: 0,
      pressure: 0.5,
    });
    await t.send("input.touch", {
      action: "down",
      contact: 1,
      x: 1,
      y: 1,
      pressure: 0.5,
    });
    await t.send("input.touch", {
      action: "up",
      contact: 0,
      x: 0,
      y: 0,
      pressure: 0.5,
    });
    const before = t.fake.control.written.length;
    await t.screen.close("session-closed");
    expect(t.fake.control.written.slice(before)).toEqual([
      injectTouch(1, 1n, 575, 1279, 576, 1280, 0),
    ]);
    expect(t.fake.closed()).toBe(1);
  });

  it("sends a key press as down then up, with the 03 §6 keycodes", async () => {
    const t = await started();
    await t.send("input.key", { key: "app_switch", action: "press" });
    await t.send("input.keyboard", { key: "forward_del", action: "down" });
    await t.send("input.keyboard", { key: "forward_del", action: "up" });
    await t.send("advanced-input.key", { key: "mute" });
    expect(t.fake.control.written).toEqual([
      injectKeycode(0, 187, 0, 0),
      injectKeycode(1, 187, 0, 0),
      injectKeycode(0, 112, 0, 0),
      injectKeycode(1, 112, 0, 0),
      injectKeycode(0, 164, 0, 0),
      injectKeycode(1, 164, 0, 0),
    ]);
    expect(t.audits).toEqual([
      { action: "stf.control.advanced-input", metadata: { key: "mute" } },
    ]);
  });

  it("opens a session without video for a key, and replaces it when the screen opens", async () => {
    const t = setup();
    await t.send("input.key", { key: "back", action: "press" });
    expect(t.controlOpens).toHaveLength(1);
    expect(t.opens).toHaveLength(0);
    expect(t.controlOnly.control.written).toEqual([
      injectKeycode(0, 4, 0, 0),
      injectKeycode(1, 4, 0, 0),
    ]);
    // The no-video session is reused for further keys.
    await t.send("input.key", { key: "home", action: "press" });
    expect(t.controlOpens).toHaveLength(1);
    expect(await t.configure(true)).toBe(ACK_DEFERRED);
    await vi.waitFor(() => expect(t.replies).toHaveLength(1));
    expect(t.controlOnly.closed()).toBe(1);
    expect(t.opens).toHaveLength(1);
    // Keys now go to the video session.
    await t.send("input.key", { key: "menu", action: "press" });
    expect(t.fake.control.written.at(-1)).toEqual(injectKeycode(1, 82, 0, 0));
  });

  it("types printable ASCII directly", async () => {
    const t = await started();
    await t.send("input.text", { text: "hello world" });
    expect(t.fake.control.written).toEqual([injectText("hello world")]);
  });

  it("reads the clipboard, pastes other text, then puts the old content back", async () => {
    const t = await started();
    const typing = t.send("input.text", { text: "hello 世界" });
    await vi.waitFor(() =>
      expect(t.fake.control.written).toEqual([getClipboard(0)]),
    );
    t.fake.control.emit("data", device.clipboard("before"));
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(2));
    expect(t.fake.control.written[1]).toEqual(
      setClipboard(1n, true, "hello 世界"),
    );
    // Split across two reads, as a socket may deliver it.
    const ack = device.ack(1n);
    t.fake.control.emit("data", ack.subarray(0, 4));
    t.fake.control.emit("data", ack.subarray(4));
    await typing;
    // Put back only after the app has had time to handle the PASTE key.
    expect(t.fake.control.written).toHaveLength(2);
    await vi.waitFor(() =>
      expect(t.fake.control.written[2]).toEqual(
        setClipboard(2n, false, "before"),
      ),
    );
  });

  it("keeps the old clipboard across two quick pastes and restores it once", async () => {
    const t = await started();
    const first = t.send("input.text", { text: "一" });
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(1));
    t.fake.control.emit("data", device.clipboard("before"));
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(2));
    t.fake.control.emit("data", device.ack(1n));
    await first;
    // Within the delay the device holds "一"; the second paste must not
    // read it as the content to restore.
    const second = t.send("input.text", { text: "二" });
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(3));
    expect(t.fake.control.written[2]).toEqual(setClipboard(2n, true, "二"));
    t.fake.control.emit("data", device.ack(2n));
    await second;
    await vi.waitFor(() =>
      expect(t.fake.control.written[3]).toEqual(
        setClipboard(3n, false, "before"),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(t.fake.control.written).toHaveLength(4);
  });

  it("puts the clipboard back at once when the channel closes", async () => {
    const t = await started();
    const typing = t.send("input.text", { text: "世界" });
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(1));
    t.fake.control.emit("data", device.clipboard("before"));
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(2));
    t.fake.control.emit("data", device.ack(1n));
    await typing;
    await t.screen.close("session-closed");
    expect(t.fake.control.written[2]).toEqual(
      setClipboard(2n, false, "before"),
    );
    expect(t.fake.closed()).toBe(1);
  });

  it("does not restore an empty clipboard", async () => {
    const t = await started();
    const typing = t.send("input.text", { text: "é" });
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(1));
    t.fake.control.emit("data", device.clipboard(""));
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(2));
    t.fake.control.emit("data", device.ack(1n));
    await typing;
    expect(t.fake.control.written).toHaveLength(2);
  });

  it("pastes without restoring when the read gets no answer, and fails without an ACK", async () => {
    const t = await started();
    // vi.waitFor in started() needs real timeouts; take them over only now.
    // A second useFakeTimers keeps the first install's toFake, so uninstall
    // first.
    vi.useRealTimers();
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
    const typing = t.send("input.text", { text: "世界" });
    const failed = expect(typing).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
    });
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(t.fake.control.written).toEqual([getClipboard(0)]);
    // The read gives up after 1 s and the paste goes out anyway.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.fake.control.written[1]).toEqual(setClipboard(1n, true, "世界"));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(t.failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    // A late ACK for it is ignored.
    t.fake.control.emit("data", device.ack(1n));
  });
});

describe("native clipboard and rotation (SR-T20)", () => {
  it("reads the next CLIPBOARD message after GET_CLIPBOARD and audits only the direction", async () => {
    const t = await started();
    const reading = t.send("clipboard.get", {});
    await vi.waitFor(() =>
      expect(t.fake.control.written).toEqual([getClipboard(0)]),
    );
    t.fake.control.emit("data", device.clipboard("剪贴板 now"));
    await expect(reading).resolves.toEqual({ text: "剪贴板 now" });
    expect(t.audits).toEqual([
      {
        action: "stf.control.clipboard-read",
        metadata: { direction: "read" },
      },
    ]);
  });

  it("opens a session without video to read the clipboard", async () => {
    const t = setup();
    const reading = t.send("clipboard.get", {});
    await vi.waitFor(() =>
      expect(t.controlOnly.control.written).toEqual([getClipboard(0)]),
    );
    t.controlOnly.control.emit("data", device.clipboard("x"));
    await expect(reading).resolves.toEqual({ text: "x" });
    expect(t.opens).toHaveLength(0);
  });

  it("reads an unanswered GET_CLIPBOARD on a live session as empty after 2 s", async () => {
    // scrcpy sends no CLIPBOARD message at all when the clipboard is empty.
    const t = await started();
    vi.useRealTimers();
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
    const reading = t.send("clipboard.get", {});
    let settled = false;
    void reading.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(t.fake.control.written).toEqual([getClipboard(0)]);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(reading).resolves.toEqual({ text: "" });
    expect(t.audits).toEqual([
      {
        action: "stf.control.clipboard-read",
        metadata: { direction: "read" },
      },
    ]);
  });

  it("still fails a read whose session ended before the device answered", async () => {
    const t = await started();
    const reading = t.send("clipboard.get", {});
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(1));
    t.fake.control.emit("close");
    await expect(reading).rejects.toMatchObject({ code: "STF_COMMAND_FAILED" });
    expect(t.audits).toEqual([]);
  });

  it("fails a pending read at once when the session ends", async () => {
    const t = await started();
    const reading = t.send("clipboard.get", {});
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(1));
    t.fake.video.emit("close");
    await expect(reading).rejects.toMatchObject({ code: "STF_COMMAND_FAILED" });
  });

  it("writes the clipboard without pasting and waits for the ACK with its own sequence", async () => {
    const t = await started();
    let done = false;
    const writing = t
      .send("clipboard.set", { text: "复制 text" })
      .then((value) => {
        done = true;
        return value;
      });
    await vi.waitFor(() =>
      expect(t.fake.control.written).toEqual([
        setClipboard(1n, false, "复制 text"),
      ]),
    );
    // An ACK for another sequence does not complete it.
    t.fake.control.emit("data", device.ack(9n));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    t.fake.control.emit("data", device.ack(1n));
    await expect(writing).resolves.toEqual({});
    expect(t.audits).toEqual([
      {
        action: "stf.control.clipboard-write",
        metadata: { direction: "write", bytes: Buffer.byteLength("复制 text") },
      },
    ]);
  });

  it("falls back to what clipboard.set wrote when the read before a paste gets no answer", async () => {
    const t = await started();
    const writing = t.send("clipboard.set", { text: "kept" });
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(1));
    t.fake.control.emit("data", device.ack(1n));
    await writing;
    const typing = t.send("input.text", { text: "世界" });
    // No answer to GET_CLIPBOARD: after 1 s the paste goes out.
    await vi.waitFor(() => expect(t.fake.control.written).toHaveLength(3), {
      timeout: 3_000,
    });
    expect(t.fake.control.written[1]).toEqual(getClipboard(0));
    t.fake.control.emit("data", device.ack(2n));
    await typing;
    await vi.waitFor(() =>
      expect(t.fake.control.written[3]).toEqual(
        setClipboard(3n, false, "kept"),
      ),
    );
  });

  it("rotates with user-rotation lock and checks the read-back", async () => {
    const t = setup();
    t.shellOutput.value = "1\n";
    await expect(t.send("device.rotate", { rotation: 90 })).resolves.toEqual(
      {},
    );
    expect(t.shellCommands).toEqual([
      "cmd window user-rotation lock 1; settings get system user_rotation",
    ]);
    t.shellOutput.value = "0\n";
    await expect(
      t.send("device.rotate", { rotation: 270 }),
    ).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      reason: "设备未切换到所请求的方向",
    });
    expect(t.shellCommands.at(-1)).toBe(
      "cmd window user-rotation lock 3; settings get system user_rotation",
    );
  });
});

/** Take over setTimeout too, once started() no longer needs vi.waitFor. */
const fakeAllTimers = () => {
  vi.useRealTimers();
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
};
const flush = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};
const pngFrames = (t: ReturnType<typeof setup>) =>
  t.binaries.filter((frame) => frame[0] === 0x89).length;

describe("degraded screen (SR-T22, D5)", () => {
  it("degrades when no keyframe arrives in time after enabling, and sends snapshots", async () => {
    // 5 s by default; shortened so the watch can run on real timers.
    const t = setup(undefined, {
      keyframeTimeoutMs: 300,
      snapshotIntervalMs: 50,
    });
    expect(await t.configure(true)).toBe(ACK_DEFERRED);
    await vi.waitFor(() => expect(t.replies).toHaveLength(1));
    // The 56001 case: codec id and session meta, then nothing.
    t.feed(wire.codec(), wire.session(576, 1280));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(t.events.map((event) => event.type)).not.toContain("screen.error");
    await vi.waitFor(() =>
      expect(t.events.map((event) => event.type)).toContain("screen.error"),
    );
    expect(t.events).toContainEqual({
      type: "screen.error",
      payload: { code: "SCREEN_ENCODER_UNAVAILABLE", retryable: true },
    });
    expect(t.events).toContainEqual({
      type: "screen.control",
      payload: { state: "updated", mode: "degraded" },
    });
    expect(t.metrics).toContainEqual(
      expect.objectContaining({
        event: "bridge.screen.degraded",
        reason: "no-keyframe",
      }),
    );
    expect(t.fake.closed()).toBe(1);
    await vi.waitFor(() => expect(pngFrames(t)).toBeGreaterThanOrEqual(2));
    expect(t.shellCommands.filter((c) => c === "screencap -p").length).toBe(
      pngFrames(t),
    );
    await t.screen.close("test");
  });

  it("degrades on a scrcpy encoder error in its log", async () => {
    const t = await started();
    const options = t.opens[0] as { log: (entry: { line: string }) => void };
    options.log({
      line: "[server] ERROR: Video encoder 'OMX.sr.invalid' for h264 not found",
    });
    await flush();
    expect(t.metrics).toContainEqual(
      expect.objectContaining({
        event: "bridge.screen.degraded",
        reason: "encoder-log",
      }),
    );
    await t.screen.close("test");
  });

  it("passes REDROID_BRIDGE_SCREEN_ENCODER to scrcpy as videoEncoder", async () => {
    const fake = fakeSession();
    const opens: Array<Record<string, unknown>> = [];
    const screen = new NativeScreen(
      {
        grant,
        emit: () => undefined,
        sendBinary: () => true,
        bufferedAmount: () => 0,
        metrics: () => undefined,
        audit: async () => undefined,
        reply: () => undefined,
        fail: () => undefined,
        close: () => undefined,
        signal: new AbortController().signal,
      } as unknown as DeviceChannel,
      {
        adb: { host: "127.0.0.1", port: 5038 },
        profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
        videoEncoder: "OMX.sr.invalid",
        openSession: async (options) => {
          opens.push(options as unknown as Record<string, unknown>);
          return fake.session;
        },
      },
    );
    await screen.handle({
      version: 1,
      id: "msg_screen_000003",
      sequence: 3,
      type: "screen.configure",
      payload: {
        enabled: true,
        width: 720,
        height: 1280,
        format: "video/h264",
      },
    } as Phase4ClientMessage);
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    expect(opens[0]).toMatchObject({ videoEncoder: "OMX.sr.invalid" });
    await screen.close("test");
  });

  it("retries video every 30 s and leaves snapshot mode on the first keyframe", async () => {
    // Two sessions: the first loses its video socket, the retry works.
    const sessions = [fakeSession(), fakeSession()];
    let index = 0;
    const v = setup(async () => sessions[index++]!.session);
    expect(await v.configure(true)).toBe(ACK_DEFERRED);
    await vi.waitFor(() => expect(v.replies).toHaveLength(1));
    sessions[0]!.video.emit(
      "data",
      Buffer.concat([wire.codec(), wire.session(576, 1280)]),
    );
    fakeAllTimers();
    sessions[0]!.video.emit("close");
    expect(v.metrics).toContainEqual(
      expect.objectContaining({ reason: "socket-ended" }),
    );
    await vi.advanceTimersByTimeAsync(29_000);
    expect(v.opens).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(v.opens).toHaveLength(2);
    const snapshotsBefore = pngFrames(v);
    expect(snapshotsBefore).toBeGreaterThan(0);
    sessions[1]!.video.emit(
      "data",
      Buffer.concat([
        wire.codec(),
        wire.session(576, 1280),
        wire.packet(capture.config),
        wire.packet(capture.key),
      ]),
    );
    expect(v.events.at(-1)).toEqual({
      type: "screen.control",
      payload: { state: "started", width: 576, height: 1280, mode: "video" },
    });
    expect(v.forwarded().slice(-2)).toEqual(["C", "K"]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pngFrames(v)).toBe(snapshotsBefore);
    await v.screen.close("test");
  });

  it("stops snapshots on enabled:false and retries video at once on enable", async () => {
    const t = await started();
    fakeAllTimers();
    t.fake.video.emit("close");
    await vi.advanceTimersByTimeAsync(600);
    expect(await t.configure(false)).toEqual({ format: "video/h264" });
    const frames = pngFrames(t);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pngFrames(t)).toBe(frames);
    const opensBefore = t.opens.length;
    expect(await t.configure(true)).toEqual({ format: "video/h264" });
    await vi.advanceTimersByTimeAsync(10);
    expect(t.opens.length).toBe(opensBefore + 1);
    await t.screen.close("test");
  });

  it("taps, swipes, types ASCII and presses keys through input in snapshot mode", async () => {
    const t = await started();
    fakeAllTimers();
    t.fake.video.emit("close");
    await vi.advanceTimersByTimeAsync(10);
    const touch = (action: string, contact: number, x: number, y: number) =>
      t.send("input.touch", { action, contact, x, y, pressure: 0.5 });
    await touch("down", 0, 0.5, 0.5);
    await vi.advanceTimersByTimeAsync(100);
    await touch("up", 0, 0.5, 0.5);
    await touch("down", 0, 0.5, 0.8);
    // A second finger is ignored.
    await touch("down", 1, 0.1, 0.1);
    await touch("move", 0, 0.5, 0.5);
    await vi.advanceTimersByTimeAsync(400);
    await touch("up", 0, 0.5, 0.3);
    await touch("up", 1, 0.1, 0.1);
    await t.send("input.key", { key: "home", action: "press" });
    await t.send("input.text", { text: "hello world" });
    await expect(t.send("input.text", { text: "世界" })).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
    expect(t.shellCommands.filter((c) => c !== "screencap -p")).toEqual([
      "input tap 288 640",
      "input swipe 288 1023 288 384 400",
      "input keyevent 3",
      "input text 'hello%sworld'",
    ]);
    await t.screen.close("test");
  });
});
