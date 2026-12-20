/**
 * scrcpy 4.1 wire format for the native screen group (03 §6): control
 * messages the bridge writes to the control socket, device messages it reads
 * back, and the video socket demuxer. Each function matches its counterpart
 * in `services/stream-gateway/internal/scrcpy` byte for byte; the shared
 * fixtures under `protocol/scrcpy-4.1/fixtures/` hold both to it.
 */

export const CONTROL = {
  INJECT_KEYCODE: 0,
  INJECT_TEXT: 1,
  INJECT_TOUCH_EVENT: 2,
  GET_CLIPBOARD: 8,
  SET_CLIPBOARD: 9,
  RESET_VIDEO: 17,
} as const;

export const DEVICE = {
  CLIPBOARD: 0,
  ACK_CLIPBOARD: 1,
  UHID_OUTPUT: 2,
} as const;

export const INJECT_TEXT_MAX_BYTES = 300;
const CONTROL_MSG_MAX_BYTES = 1 << 18;
export const CLIPBOARD_TEXT_MAX_BYTES = CONTROL_MSG_MAX_BYTES - 14;
/** `"h264"` as the big-endian codec id of the video socket. */
const CODEC_H264 = 0x68323634;
const MAX_PACKET_BYTES = 8 << 20;

const protocolError = (message: string) =>
  Object.assign(new Error(message), { code: "ADB_PROTOCOL_ERROR" });

/**
 * UTF-8 bytes of `text`, at most `max`. Same as the gateway's truncateUTF8:
 * after the cut it drops trailing continuation bytes and then a trailing lead
 * byte, so a cut that lands just after a complete multi-byte character drops
 * that character too. Kept as is so both sides send identical bytes.
 */
const truncateUtf8 = (text: string, max: number): Buffer => {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return bytes;
  let end = max;
  while (end > 0 && (bytes[end - 1]! & 0xc0) === 0x80) end -= 1;
  if (end > 0 && (bytes[end - 1]! & 0xc0) === 0xc0) end -= 1;
  return bytes.subarray(0, end);
};

/** Pressure in [0, 1] as scrcpy's unsigned 16-bit fixed point. */
const toU16Fixed = (value: number): number => {
  if (!(value > 0)) return 0;
  if (value >= 1) return 0xffff;
  return Math.min(0xffff, Math.trunc(value * 0x10000));
};

export const injectKeycode = (
  action: 0 | 1,
  keycode: number,
  repeat: number,
  metastate: number,
): Buffer => {
  const buffer = Buffer.alloc(14);
  buffer[0] = CONTROL.INJECT_KEYCODE;
  buffer[1] = action;
  buffer.writeUInt32BE(keycode >>> 0, 2);
  buffer.writeUInt32BE(repeat >>> 0, 6);
  buffer.writeUInt32BE(metastate >>> 0, 10);
  return buffer;
};

/** UTF-8, cut to 300 bytes at a character boundary. */
export const injectText = (text: string): Buffer => {
  const payload = truncateUtf8(text, INJECT_TEXT_MAX_BYTES);
  const buffer = Buffer.alloc(5 + payload.length);
  buffer[0] = CONTROL.INJECT_TEXT;
  buffer.writeUInt32BE(payload.length, 1);
  payload.copy(buffer, 5);
  return buffer;
};

/**
 * One touch event. `x`/`y` are device pixels in a `width`×`height` frame;
 * action button and buttons are 0 (a finger, as the gateway sends).
 */
export const injectTouch = (
  action: number,
  pointerId: bigint,
  x: number,
  y: number,
  width: number,
  height: number,
  pressure: number,
): Buffer => {
  const buffer = Buffer.alloc(32);
  buffer[0] = CONTROL.INJECT_TOUCH_EVENT;
  buffer[1] = action;
  buffer.writeBigUInt64BE(BigInt.asUintN(64, pointerId), 2);
  buffer.writeInt32BE(x | 0, 10);
  buffer.writeInt32BE(y | 0, 14);
  buffer.writeUInt16BE(width & 0xffff, 18);
  buffer.writeUInt16BE(height & 0xffff, 20);
  buffer.writeUInt16BE(toU16Fixed(pressure), 22);
  // action button (24) and buttons (28) stay 0.
  return buffer;
};

/** `copyKey`: 0 none, 1 copy, 2 cut (scrcpy's COPY_KEY_*). */
export const getClipboard = (copyKey: 0 | 1 | 2): Buffer =>
  Buffer.from([CONTROL.GET_CLIPBOARD, copyKey]);

export const setClipboard = (
  sequence: bigint,
  paste: boolean,
  text: string,
): Buffer => {
  const payload = truncateUtf8(text, CLIPBOARD_TEXT_MAX_BYTES);
  const buffer = Buffer.alloc(14 + payload.length);
  buffer[0] = CONTROL.SET_CLIPBOARD;
  buffer.writeBigUInt64BE(BigInt.asUintN(64, sequence), 1);
  buffer[9] = paste ? 1 : 0;
  buffer.writeUInt32BE(payload.length, 10);
  payload.copy(buffer, 14);
  return buffer;
};

export const resetVideo = (): Buffer => Buffer.from([CONTROL.RESET_VIDEO]);

export type DeviceMessage =
  | { type: "clipboard"; text: string }
  | { type: "ack-clipboard"; sequence: bigint }
  | { type: "uhid-output" };

/**
 * Every complete device message at the start of `buffer`, and how many bytes
 * they used; an incomplete trailing message is left for the next call. An
 * unknown type is a protocol error (the stream cannot be resynchronised).
 */
export const decodeDeviceMessages = (
  buffer: Buffer,
): { messages: DeviceMessage[]; consumed: number } => {
  const messages: DeviceMessage[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const type = buffer[offset];
    const left = buffer.length - offset;
    if (type === DEVICE.CLIPBOARD) {
      if (left < 5) break;
      const length = buffer.readUInt32BE(offset + 1);
      if (left < 5 + length) break;
      messages.push({
        type: "clipboard",
        text: buffer.subarray(offset + 5, offset + 5 + length).toString("utf8"),
      });
      offset += 5 + length;
    } else if (type === DEVICE.ACK_CLIPBOARD) {
      if (left < 9) break;
      messages.push({
        type: "ack-clipboard",
        sequence: buffer.readBigUInt64BE(offset + 1),
      });
      offset += 9;
    } else if (type === DEVICE.UHID_OUTPUT) {
      if (left < 5) break;
      const length = buffer.readUInt16BE(offset + 3);
      if (left < 5 + length) break;
      messages.push({ type: "uhid-output" });
      offset += 5 + length;
    } else throw protocolError(`unknown scrcpy device message type ${type}`);
  }
  return { messages, consumed: offset };
};

export type VideoEvent =
  | { kind: "session"; width: number; height: number }
  | {
      kind: "packet";
      config: boolean;
      key: boolean;
      pts: bigint;
      data: Buffer;
    };

const FLAG_SESSION = 1n << 63n;
const FLAG_CONFIG = 1n << 62n;
const FLAG_KEY = 1n << 61n;
const PTS_MASK = FLAG_KEY - 1n;

/**
 * The video socket after the dummy byte: a 4-byte codec id, then 12-byte
 * headers each followed by a packet, or a session meta (bit 63) carrying the
 * size. `push` takes chunks of any size and returns the events completed by
 * it. Chunks are queued and only joined when a header or a whole packet is
 * available, so an 8 MiB keyframe arriving in 64 KiB pieces is copied once.
 */
export class VideoDemuxer {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private codecSeen = false;

  push(chunk: Buffer): VideoEvent[] {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.buffered += chunk.length;
    }
    const events: VideoEvent[] = [];
    if (!this.codecSeen) {
      if (this.buffered < 4) return events;
      const codec = this.take(4).readUInt32BE(0);
      this.codecSeen = true;
      if (codec === 0 || codec === 1)
        throw protocolError(`scrcpy video stream disabled: codec ${codec}`);
      if (codec !== CODEC_H264)
        throw protocolError(
          `scrcpy video codec ${codec.toString(16).padStart(8, "0")} is not h264`,
        );
    }
    for (;;) {
      if (this.buffered < 12) return events;
      const header = this.peek(12);
      const word = header.readBigUInt64BE(0);
      const rest = header.readUInt32BE(8);
      if ((word & FLAG_SESSION) !== 0n) {
        this.take(12);
        events.push({
          kind: "session",
          width: Number(word & 0xffffffffn),
          height: rest,
        });
        continue;
      }
      if (rest > MAX_PACKET_BYTES)
        throw protocolError(`scrcpy packet size ${rest}`);
      if (this.buffered < 12 + rest) return events;
      this.take(12);
      const data = this.take(rest);
      const config = (word & FLAG_CONFIG) !== 0n;
      events.push({
        kind: "packet",
        config,
        key: config ? false : (word & FLAG_KEY) !== 0n,
        pts: config ? 0n : word & PTS_MASK,
        data,
      });
    }
  }

  /** The first `length` buffered bytes without consuming them. */
  private peek(length: number): Buffer {
    const first = this.chunks[0]!;
    if (first.length >= length) return first.subarray(0, length);
    const joined = Buffer.concat(this.chunks);
    this.chunks = [joined];
    return joined.subarray(0, length);
  }

  /** Removes and returns the first `length` buffered bytes (an owned copy). */
  private take(length: number): Buffer {
    const out = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      const first = this.chunks[0]!;
      const needed = length - filled;
      if (first.length <= needed) {
        first.copy(out, filled);
        filled += first.length;
        this.chunks.shift();
      } else {
        first.copy(out, filled, 0, needed);
        this.chunks[0] = first.subarray(needed);
        filled = length;
      }
    }
    this.buffered -= length;
    return out;
  }
}
