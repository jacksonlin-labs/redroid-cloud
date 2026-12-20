/**
 * Plays the native screen's H.264 packets (stf-retirement 01 §5.4) with
 * WebCodecs, drawing each decoded frame onto a canvas.
 *
 * - A config packet (SPS/PPS) is kept and goes in front of the next keyframe,
 *   as one `key` chunk; the decoder is (re)configured from its SPS whenever
 *   that changes. Annex-B, so no `description`.
 * - Nothing is decoded before a keyframe. More than 3 chunks queued in the
 *   decoder drops input until the next keyframe, so a slow machine falls
 *   behind by at most a few frames instead of seconds.
 * - A decoder error closes the decoder; the next keyframe starts a new one.
 */

import { avcCodecFromConfig } from "./screen-frame.js";

type H264Packet = {
  config: boolean;
  key: boolean;
  pts: number;
  data: Uint8Array;
};

/** The part of `VideoDecoder` the player uses. */
export interface DecoderLike {
  readonly state: string;
  readonly decodeQueueSize: number;
  configure(config: VideoDecoderConfig): void;
  decode(chunk: EncodedVideoChunk): void;
  close(): void;
}

/** A canvas whose 2D context can draw a decoded frame (an HTMLCanvasElement). */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: "2d"): FrameContext | null;
}

export interface FrameContext {
  drawImage(image: VideoFrame, x: number, y: number): void;
}

export interface H264PlayerOptions {
  canvas: CanvasLike;
  onFirstFrame?: () => void;
  onError?: (error: unknown) => void;
  /** Injectable for tests; WebCodecs by default. */
  createDecoder?: (init: {
    output: (frame: VideoFrame) => void;
    error: (error: unknown) => void;
  }) => DecoderLike;
  createChunk?: (init: EncodedVideoChunkInit) => EncodedVideoChunk;
}

const MAX_QUEUED = 3;

const concat = (first: Uint8Array, second: Uint8Array) => {
  const joined = new Uint8Array(first.length + second.length);
  joined.set(first, 0);
  joined.set(second, first.length);
  return joined;
};

export class H264Player {
  private decoder: DecoderLike | null = null;
  private configuredCodec: string | null = null;
  private config: Uint8Array | null = null;
  private codec: string | null = null;
  private waitingKey = true;
  private firstFrameShown = false;
  private closed = false;
  /** Chunks dropped by the queue limit or while waiting for a keyframe. */
  dropped = 0;

  constructor(private readonly options: H264PlayerOptions) {}

  push(packet: H264Packet) {
    if (this.closed) return;
    if (packet.config) {
      this.config = packet.data.slice();
      this.codec = avcCodecFromConfig(this.config);
      return;
    }
    if (packet.key) {
      this.decodeKey(packet);
      return;
    }
    const decoder = this.decoder;
    if (
      this.waitingKey ||
      !decoder ||
      decoder.state !== "configured" ||
      decoder.decodeQueueSize > MAX_QUEUED
    ) {
      this.dropped += 1;
      this.waitingKey = true;
      return;
    }
    decoder.decode(this.chunk("delta", packet.pts, packet.data));
  }

  /** Decode from the next keyframe on (after a retry or a resume). */
  reset() {
    this.waitingKey = true;
  }

  close() {
    this.closed = true;
    this.closeDecoder();
  }

  private decodeKey(packet: H264Packet) {
    if (!this.config || !this.codec) {
      // A keyframe without its SPS/PPS cannot be decoded.
      this.dropped += 1;
      return;
    }
    let decoder = this.decoder;
    if (!decoder || decoder.state === "closed") {
      decoder = this.openDecoder();
      this.configuredCodec = null;
    }
    if (this.configuredCodec !== this.codec || decoder.state !== "configured") {
      decoder.configure({ codec: this.codec, optimizeForLatency: true });
      this.configuredCodec = this.codec;
    }
    decoder.decode(
      this.chunk("key", packet.pts, concat(this.config, packet.data)),
    );
    this.waitingKey = false;
  }

  private chunk(type: "key" | "delta", timestamp: number, data: Uint8Array) {
    const create =
      this.options.createChunk ??
      ((init: EncodedVideoChunkInit) => new EncodedVideoChunk(init));
    return create({ type, timestamp, data });
  }

  private openDecoder(): DecoderLike {
    const init = {
      output: (frame: VideoFrame) => this.draw(frame),
      error: (error: unknown) => {
        this.closeDecoder();
        this.waitingKey = true;
        this.options.onError?.(error);
      },
    };
    const decoder: DecoderLike = this.options.createDecoder
      ? this.options.createDecoder(init)
      : new VideoDecoder(init);
    this.decoder = decoder;
    return decoder;
  }

  private closeDecoder() {
    const decoder = this.decoder;
    this.decoder = null;
    this.configuredCodec = null;
    if (decoder && decoder.state !== "closed") decoder.close();
  }

  private draw(frame: VideoFrame) {
    try {
      if (this.closed) return;
      const canvas = this.options.canvas;
      if (canvas.width !== frame.displayWidth)
        canvas.width = frame.displayWidth;
      if (canvas.height !== frame.displayHeight)
        canvas.height = frame.displayHeight;
      canvas.getContext("2d")?.drawImage(frame, 0, 0);
      if (!this.firstFrameShown) {
        this.firstFrameShown = true;
        // Read by the SR-T23 first-frame bench.
        performance.mark("redroid:first-frame");
        this.options.onFirstFrame?.();
      }
    } finally {
      frame.close();
    }
  }
}
