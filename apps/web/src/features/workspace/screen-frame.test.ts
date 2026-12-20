import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  avcCodecFromConfig,
  negotiateScreenFormat,
  parseScreenFrame,
  PROBE_CODEC,
} from "./screen-frame.js";

/** The scrcpy video capture from LAN: codec id, session meta, then packets. */
const capture = readFileSync(
  new URL(
    "../../../../../protocol/scrcpy-4.1/fixtures/video-h264-standard.bin",
    import.meta.url,
  ),
);

/** The first config packet (SPS/PPS) of the capture, as the bridge forwards it. */
const realConfig = (() => {
  // 4-byte codec id, 12-byte session meta, then the first packet's header.
  const offset = 4 + 12;
  const size = capture.readUInt32BE(offset + 8);
  return new Uint8Array(capture.subarray(offset + 12, offset + 12 + size));
})();

const v2 = (flags: number, pts: bigint, payload: number[]) => {
  const frame = new Uint8Array(20 + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint8(0, 0x02);
  view.setUint8(1, flags);
  view.setUint32(4, 576);
  view.setUint32(8, 1280);
  view.setBigUint64(12, pts);
  frame.set(payload, 20);
  return frame.buffer;
};

describe("screen frames (03 §5)", () => {
  it("reads a v2 keyframe header", () => {
    const frame = parseScreenFrame(v2(0x02, 123_456n, [0, 0, 0, 1, 0x65]));
    expect(frame).toMatchObject({
      kind: "h264",
      config: false,
      key: true,
      width: 576,
      height: 1280,
      pts: 123_456,
    });
    expect(frame.kind === "h264" && Array.from(frame.data)).toEqual([
      0, 0, 0, 1, 0x65,
    ]);
  });

  it("reads the config flag", () => {
    expect(parseScreenFrame(v2(0x01, 0n, [0]))).toMatchObject({
      kind: "h264",
      config: true,
      key: false,
    });
  });

  it("tells JPEG and PNG images apart and drops anything else", () => {
    expect(parseScreenFrame(new Uint8Array([0xff, 0xd8]).buffer)).toMatchObject(
      { kind: "image", mime: "image/jpeg" },
    );
    expect(parseScreenFrame(new Uint8Array([0x89, 0x50]).buffer)).toMatchObject(
      { kind: "image", mime: "image/png" },
    );
    expect(parseScreenFrame(new Uint8Array([0x07]).buffer)).toEqual({
      kind: "unknown",
    });
    // A v2 byte without a whole header.
    expect(parseScreenFrame(new Uint8Array([0x02, 0, 0]).buffer)).toEqual({
      kind: "unknown",
    });
    expect(parseScreenFrame(new ArrayBuffer(0))).toEqual({ kind: "unknown" });
  });
});

describe("avcCodecFromConfig", () => {
  it("reads profile, constraints and level from the real SPS", () => {
    // LAN capture: Constrained Baseline (66, constraint_set0/1), level 4.1.
    expect(avcCodecFromConfig(realConfig)).toBe("avc1.42C029");
  });

  it("finds the SPS after another NAL unit and with 3-byte start codes", () => {
    expect(
      avcCodecFromConfig(
        new Uint8Array([0, 0, 1, 0x09, 0xf0, 0, 0, 1, 0x67, 0x64, 0x00, 0x1f]),
      ),
    ).toBe("avc1.64001F");
  });

  it("returns null without a complete SPS", () => {
    expect(avcCodecFromConfig(new Uint8Array([0, 0, 0, 1, 0x68, 1, 2]))).toBe(
      null,
    );
    expect(avcCodecFromConfig(new Uint8Array([0, 0, 0, 1, 0x67, 0x42]))).toBe(
      null,
    );
  });
});

describe("negotiateScreenFormat (01 §5.4)", () => {
  const supported = async (codec: string) => codec === PROBE_CODEC;
  const unsupported = async () => false;

  it("picks h264 when offered and decodable", async () => {
    await expect(
      negotiateScreenFormat(["video/h264"], supported),
    ).resolves.toBe("video/h264");
  });

  it("falls back to jpeg when the browser cannot decode h264", async () => {
    await expect(
      negotiateScreenFormat(["video/h264", "image/jpeg"], unsupported),
    ).resolves.toBe("image/jpeg");
    await expect(
      negotiateScreenFormat(["video/h264", "image/jpeg"], null),
    ).resolves.toBe("image/jpeg");
  });

  it("treats a bridge without screenFormats as jpeg only", async () => {
    await expect(negotiateScreenFormat(undefined, supported)).resolves.toBe(
      "image/jpeg",
    );
  });

  it("has nothing to show when only h264 is offered and cannot be decoded", async () => {
    await expect(
      negotiateScreenFormat(["video/h264"], unsupported),
    ).resolves.toBe(null);
    await expect(negotiateScreenFormat(["video/h264"], null)).resolves.toBe(
      null,
    );
  });
});
