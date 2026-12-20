import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  decodeDeviceMessages,
  getClipboard,
  injectKeycode,
  injectText,
  injectTouch,
  resetVideo,
  setClipboard,
  VideoDemuxer,
  type VideoEvent,
} from "./scrcpy-protocol.js";

const fixtures = new URL(
  "../../../protocol/scrcpy-4.1/fixtures/",
  import.meta.url,
);
const control = (name: string) =>
  readFileSync(new URL(`control/${name}`, fixtures));

/**
 * The same calls as `controlFixtures()` in
 * services/stream-gateway/internal/scrcpy/control_fixture_test.go.
 */
const ENCODED: Record<string, () => Buffer> = {
  "inject-keycode.bin": () => injectKeycode(1, 0x42, 5, 0x41),
  "inject-keycode-home-down.bin": () => injectKeycode(0, 3, 0, 0),
  "inject-text.bin": () => injectText("hello, world!"),
  "inject-text-cjk.bin": () => injectText("hello 世界"),
  "inject-text-truncated-partial.bin": () => injectText(`${"a".repeat(299)}世`),
  "inject-text-truncated-complete.bin": () =>
    injectText(`${"a".repeat(298)}éb`),
  "inject-text-exact.bin": () => injectText(`${"a".repeat(297)}世`),
  "inject-touch-down.bin": () => injectTouch(0, 0n, 540, 1200, 1080, 2400, 1),
  "inject-touch-move-half.bin": () =>
    injectTouch(2, 1n, 100, 2399, 1080, 2400, 0.5),
  "inject-touch-up-zero.bin": () => injectTouch(1, 9n, 0, 0, 1080, 2400, 0),
  "inject-touch-large-pointer.bin": () =>
    injectTouch(0, 0x1234567887654321n, 100, 200, 1080, 1920, 0.25),
  "get-clipboard-none.bin": () => getClipboard(0),
  "get-clipboard-copy.bin": () => getClipboard(1),
  "set-clipboard.bin": () =>
    setClipboard(0x0102030405060708n, false, "复制 text"),
  "set-clipboard-paste.bin": () => setClipboard(7n, true, "hello"),
  "set-clipboard-empty.bin": () => setClipboard(0n, false, ""),
  "reset-video.bin": () => resetVideo(),
};

describe("scrcpy control messages match the Go gateway byte for byte", () => {
  it("covers every control fixture the Go test writes", () => {
    const files = readdirSync(new URL("control/", fixtures)).filter(
      (name) => !name.startsWith("device-"),
    );
    expect(files.sort()).toEqual(Object.keys(ENCODED).sort());
  });

  for (const [name, encode] of Object.entries(ENCODED))
    it(name, () => {
      expect(encode().equals(control(name))).toBe(true);
    });

  it("keeps a cut that lands inside a character at the boundary before it", () => {
    const partial = injectText(`${"a".repeat(299)}世`);
    expect(partial.readUInt32BE(1)).toBe(299);
    const complete = injectText(`${"a".repeat(298)}éb`);
    // The gateway drops the complete "é" as well; so does the port.
    expect(complete.readUInt32BE(1)).toBe(298);
  });
});

describe("scrcpy device messages", () => {
  it("decodes the mixed fixture into clipboard, ack and uhid output", () => {
    const buffer = control("device-mixed.bin");
    const { messages, consumed } = decodeDeviceMessages(buffer);
    expect(consumed).toBe(buffer.length);
    expect(messages).toEqual([
      { type: "clipboard", text: "剪贴板 text" },
      { type: "ack-clipboard", sequence: 0x0102030405060708n },
      { type: "uhid-output" },
    ]);
  });

  it("leaves an incomplete trailing message for the next read, at every split", () => {
    const buffer = control("device-mixed.bin");
    for (let cut = 0; cut <= buffer.length; cut += 1) {
      const first = decodeDeviceMessages(buffer.subarray(0, cut));
      const rest = Buffer.concat([
        buffer.subarray(first.consumed, cut),
        buffer.subarray(cut),
      ]);
      const second = decodeDeviceMessages(rest);
      expect([...first.messages, ...second.messages]).toHaveLength(3);
      expect(first.consumed + second.consumed).toBe(buffer.length);
    }
  });

  it("refuses an unknown device message type", () => {
    expect(() => decodeDeviceMessages(Buffer.from([7, 0, 0]))).toThrow(
      expect.objectContaining({ code: "ADB_PROTOCOL_ERROR" }),
    );
  });
});

const video = readFileSync(new URL("video-h264-standard.bin", fixtures));

const demux = (pieces: Buffer[]): VideoEvent[] => {
  const demuxer = new VideoDemuxer();
  return pieces.flatMap((piece) => demuxer.push(piece));
};

/** Deterministic pseudo-random cut points, so a failure reproduces. */
const randomPieces = (buffer: Buffer, seed: number, max: number): Buffer[] => {
  const pieces: Buffer[] = [];
  let state = seed;
  for (let offset = 0; offset < buffer.length;) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    const size = 1 + (state % max);
    pieces.push(buffer.subarray(offset, offset + size));
    offset += size;
  }
  return pieces;
};

const summary = (events: VideoEvent[]) =>
  events.map((event) =>
    event.kind === "session"
      ? `session ${event.width}x${event.height}`
      : `${event.config ? "C" : event.key ? "K" : "P"} ${event.pts} ${event.data.length} ${event.data.subarray(0, 8).toString("hex")}`,
  );

describe("VideoDemuxer on the LAN capture (video-h264-standard.bin)", () => {
  const whole = demux([video]);

  it("reads the session, the SPS/PPS config packet and Annex-B frames", () => {
    expect(whole[0]).toEqual({ kind: "session", width: 576, height: 1280 });
    const config = whole[1];
    expect(config?.kind === "packet" && config.config).toBe(true);
    const frames = whole
      .slice(2)
      .filter(
        (event): event is Extract<VideoEvent, { kind: "packet" }> =>
          event.kind === "packet" && !event.config,
      );
    expect(frames.length).toBeGreaterThanOrEqual(30);
    expect(frames.some((frame) => frame.key)).toBe(true);
    for (const frame of frames)
      expect(frame.data.subarray(0, 4).equals(Buffer.from([0, 0, 0, 1]))).toBe(
        true,
      );
    const pts = frames.map((frame) => frame.pts);
    expect([...pts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(pts);
  });

  it("gives the same events whatever the chunk sizes", () => {
    const expected = summary(whole);
    expect(summary(demux(randomPieces(video, 1, 7)))).toEqual(expected);
    expect(summary(demux(randomPieces(video, 2, 1500)))).toEqual(expected);
    expect(summary(demux(randomPieces(video, 3, 65536)))).toEqual(expected);
    // One byte at a time over the first 4 KiB, then the rest at once.
    expect(
      summary(
        demux([
          ...randomPieces(video.subarray(0, 4096), 4, 1),
          video.subarray(4096),
        ]),
      ),
    ).toEqual(expected);
  });

  it("refuses a codec other than h264 and a disabled stream", () => {
    expect(() => new VideoDemuxer().push(Buffer.from("av01"))).toThrow(
      expect.objectContaining({ code: "ADB_PROTOCOL_ERROR" }),
    );
    expect(() => new VideoDemuxer().push(Buffer.from([0, 0, 0, 0]))).toThrow(
      expect.objectContaining({ code: "ADB_PROTOCOL_ERROR" }),
    );
  });

  it("refuses a packet larger than 8 MiB", () => {
    const header = Buffer.alloc(12);
    header.writeUInt32BE((8 << 20) + 1, 8);
    expect(() =>
      new VideoDemuxer().push(Buffer.concat([Buffer.from("h264"), header])),
    ).toThrow(expect.objectContaining({ code: "ADB_PROTOCOL_ERROR" }));
  });
});
