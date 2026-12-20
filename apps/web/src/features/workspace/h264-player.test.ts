import { describe, expect, it, vi } from "vitest";

import { H264Player, type DecoderLike } from "./h264-player.js";

const sps = (level: number) =>
  new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xc0, level, 0, 0, 0, 1, 0x68, 0xce]);
const keyData = new Uint8Array([0, 0, 0, 1, 0x65, 0x88]);
const deltaData = new Uint8Array([0, 0, 0, 1, 0x41, 0x9a]);

class FakeDecoder implements DecoderLike {
  state: "unconfigured" | "configured" | "closed" = "unconfigured";
  decodeQueueSize = 0;
  configs: VideoDecoderConfig[] = [];
  chunks: EncodedVideoChunkInit[] = [];
  constructor(
    readonly init: {
      output: (frame: VideoFrame) => void;
      error: (error: unknown) => void;
    },
  ) {}
  configure(config: VideoDecoderConfig) {
    this.configs.push(config);
    this.state = "configured";
  }
  decode(chunk: EncodedVideoChunk) {
    this.chunks.push(chunk as unknown as EncodedVideoChunkInit);
  }
  close() {
    this.state = "closed";
  }
}

const setup = () => {
  const decoders: FakeDecoder[] = [];
  const drawn: VideoFrame[] = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (frame: VideoFrame) => {
        drawn.push(frame);
      },
    }),
  };
  const errors: unknown[] = [];
  const firstFrames: number[] = [];
  const player = new H264Player({
    canvas,
    onFirstFrame: () => firstFrames.push(Date.now()),
    onError: (error) => errors.push(error),
    createDecoder: (init) => {
      const decoder = new FakeDecoder(init);
      decoders.push(decoder);
      return decoder;
    },
    // A plain record stands in for EncodedVideoChunk.
    createChunk: (init) => init as unknown as EncodedVideoChunk,
  });
  const frame = (width: number, height: number) => {
    const closed = { value: false };
    return {
      // The player only reads the display size and closes the frame.
      frame: {
        displayWidth: width,
        displayHeight: height,
        close: () => {
          closed.value = true;
        },
      } as unknown as VideoFrame,
      closed,
    };
  };
  return { player, decoders, drawn, canvas, errors, firstFrames, frame };
};

const config = (level = 0x29) => ({
  config: true,
  key: false,
  pts: 0,
  data: sps(level),
});
const key = (pts: number) => ({ config: false, key: true, pts, data: keyData });
const delta = (pts: number) => ({
  config: false,
  key: false,
  pts,
  data: deltaData,
});

describe("H264Player (01 §5.4)", () => {
  it("decodes nothing before a keyframe, then config + keyframe as one key chunk", () => {
    const t = setup();
    t.player.push(delta(1));
    t.player.push(config());
    t.player.push(delta(2));
    expect(t.decoders).toHaveLength(0);
    t.player.push(key(3));
    t.player.push(delta(4));
    const [decoder] = t.decoders;
    expect(decoder?.configs).toEqual([
      { codec: "avc1.42C029", optimizeForLatency: true },
    ]);
    expect(decoder?.chunks.map((chunk) => chunk.type)).toEqual([
      "key",
      "delta",
    ]);
    expect(Array.from(decoder!.chunks[0]!.data as Uint8Array)).toEqual([
      ...sps(0x29),
      ...keyData,
    ]);
    expect(decoder?.chunks[0]?.timestamp).toBe(3);
    expect(t.player.dropped).toBe(2);
  });

  it("drops a keyframe that has no config yet", () => {
    const t = setup();
    t.player.push(key(1));
    expect(t.decoders).toHaveLength(0);
    expect(t.player.dropped).toBe(1);
  });

  it("reconfigures when the SPS changes and not otherwise", () => {
    const t = setup();
    t.player.push(config());
    t.player.push(key(1));
    t.player.push(config());
    t.player.push(key(2));
    t.player.push(config(0x1f));
    t.player.push(key(3));
    expect(t.decoders[0]?.configs.map((value) => value.codec)).toEqual([
      "avc1.42C029",
      "avc1.42C01F",
    ]);
  });

  it("drops input to the next keyframe when more than 3 chunks are queued", () => {
    const t = setup();
    t.player.push(config());
    t.player.push(key(1));
    const decoder = t.decoders[0]!;
    decoder.decodeQueueSize = 4;
    t.player.push(delta(2));
    decoder.decodeQueueSize = 0;
    // Still waiting for a keyframe although the queue drained.
    t.player.push(delta(3));
    t.player.push(key(4));
    t.player.push(delta(5));
    expect(decoder.chunks.map((chunk) => chunk.timestamp)).toEqual([1, 4, 5]);
    expect(t.player.dropped).toBe(2);
  });

  it("draws each frame at its own size, closes it, and marks the first one", () => {
    const t = setup();
    const mark = vi.spyOn(performance, "mark");
    t.player.push(config());
    t.player.push(key(1));
    const first = t.frame(576, 1280);
    t.decoders[0]!.init.output(first.frame);
    const second = t.frame(1280, 576);
    t.decoders[0]!.init.output(second.frame);
    expect(t.drawn).toEqual([first.frame, second.frame]);
    expect(first.closed.value && second.closed.value).toBe(true);
    expect([t.canvas.width, t.canvas.height]).toEqual([1280, 576]);
    expect(t.firstFrames).toHaveLength(1);
    expect(mark).toHaveBeenCalledWith("redroid:first-frame");
    mark.mockRestore();
  });

  it("reports a decoder error and starts a new decoder at the next keyframe", () => {
    const t = setup();
    t.player.push(config());
    t.player.push(key(1));
    t.decoders[0]!.init.error(new Error("decode failed"));
    expect(t.errors).toHaveLength(1);
    expect(t.decoders[0]!.state).toBe("closed");
    t.player.push(delta(2));
    expect(t.decoders).toHaveLength(1);
    t.player.push(key(3));
    expect(t.decoders).toHaveLength(2);
    expect(t.decoders[1]!.configs).toHaveLength(1);
    expect(t.decoders[1]!.chunks.map((chunk) => chunk.type)).toEqual(["key"]);
  });

  it("waits for a keyframe again after reset, and stops after close", () => {
    const t = setup();
    t.player.push(config());
    t.player.push(key(1));
    t.player.reset();
    t.player.push(delta(2));
    expect(t.decoders[0]!.chunks).toHaveLength(1);
    t.player.close();
    expect(t.decoders[0]!.state).toBe("closed");
    t.player.push(key(3));
    expect(t.decoders).toHaveLength(1);
  });
});
