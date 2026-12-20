/**
 * Snapshot mode for a device whose video encoder does not work (01 §5.3, D5).
 * A `screencap -p` PNG every 500 ms goes out as an image frame (PNG starts
 * with 0x89, so the browser tells it from binary frame v2); input goes through
 * the `input` command, single finger only.
 *
 * Touch: a contact that lifts within 300 ms having moved less than 10 px is a
 * tap; anything else becomes one `input swipe` from where it went down to
 * where it lifted, lasting as long as the gesture did.
 */

import { inputTextCommand } from "@redroid/device-port";

import type { AdbExecutor } from "./adb-exec.js";

export const DEGRADED_FRAME_INTERVAL_MS = 500;
export const TAP_MAX_MS = 300;
export const TAP_MAX_PX = 10;

/**
 * scrcpy 4.1's encoder failures (SurfaceEncoder). The not-found line reads
 * "Video encoder 'X' for h264 not found" on LAN, "for <codec>" included.
 */
export const ENCODER_ERROR =
  /Capture\/encoding error|Video encoding error|Could not create (?:default )?video encoder|Video encoder '[^']*' (?:for \w+ )?not found/;

const degradedError = (code: string, message: string, reason?: string) =>
  Object.assign(new Error(message), { code, ...(reason ? { reason } : {}) });

/** Width and height from a PNG's IHDR chunk, or null. */
export const pngSize = (
  png: Buffer,
): { width: number; height: number } | null =>
  png.length >= 24 && png.readUInt32BE(0) === 0x89504e47
    ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
    : null;

/** Printable ASCII that `input text` can type. */
const asciiText = /^[\x20-\x7e]*$/;

export interface DegradedScreenOptions {
  executor: AdbExecutor;
  serial: string;
  /** One PNG frame for the browser; false when it was not sent. */
  send: (frame: Buffer) => boolean;
  intervalMs?: number;
  now?: () => number;
}

export class DegradedScreen {
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private size: { width: number; height: number } | null = null;
  private active: {
    contact: number;
    start: { x: number; y: number; at: number };
    last: { x: number; y: number };
  } | null = null;
  /** Frames sent and screencaps that failed, for the interval metric. */
  frames = 0;
  failures = 0;

  constructor(private readonly options: DegradedScreenOptions) {}

  get isRunning() {
    return this.running;
  }

  /** The latest frame's size, which taps are mapped onto. */
  get frameSize() {
    return this.size;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop() {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.active = null;
  }

  private schedule(delay: number) {
    this.timer = setTimeout(() => {
      this.timer = null;
      const next = () => {
        if (this.running)
          this.schedule(this.options.intervalMs ?? DEGRADED_FRAME_INTERVAL_MS);
      };
      void this.capture()
        .then(next, () => {
          this.failures += 1;
          next();
        })
        // next() only arms a timer; nothing in it is expected to throw.
        .catch(() => {
          this.failures += 1;
        });
    }, delay);
  }

  private async capture() {
    const result = await this.options.executor.runShell(
      this.options.serial,
      "screencap -p",
      { timeoutMs: 10_000, maxBytes: 32 * 1024 * 1024 },
    );
    if (!this.running) return;
    const size = pngSize(result.stdout);
    if (!size || result.truncated) {
      this.failures += 1;
      return;
    }
    this.size = size;
    if (this.options.send(result.stdout)) this.frames += 1;
  }

  private shell(command: string) {
    return this.options.executor.runShell(this.options.serial, command, {
      timeoutMs: 15_000,
      maxBytes: 4 * 1024,
    });
  }

  /** `x`, `y` in [0, 1] of the frame the browser shows. */
  async touch(
    action: "down" | "move" | "up" | "cancel",
    contact: number,
    x: number,
    y: number,
  ): Promise<void> {
    const size = this.size;
    if (!size)
      throw degradedError(
        "CAPABILITY_UNSUPPORTED",
        "no snapshot yet",
        "画面未就绪，无法触控",
      );
    const now = (this.options.now ?? Date.now)();
    const point = {
      x: Math.round(x * (size.width - 1)),
      y: Math.round(y * (size.height - 1)),
    };
    if (action === "down") {
      // Single touch only: a second finger is ignored, not refused.
      if (this.active) return;
      this.active = { contact, start: { ...point, at: now }, last: point };
      return;
    }
    const active = this.active;
    if (!active || active.contact !== contact) return;
    if (action === "move") {
      active.last = point;
      return;
    }
    this.active = null;
    if (action === "cancel") return;
    const elapsed = now - active.start.at;
    const travelled = Math.hypot(
      point.x - active.start.x,
      point.y - active.start.y,
    );
    if (elapsed < TAP_MAX_MS && travelled < TAP_MAX_PX)
      await this.shell(`input tap ${active.start.x} ${active.start.y}`);
    else
      await this.shell(
        `input swipe ${active.start.x} ${active.start.y} ${point.x} ${point.y} ${Math.max(50, elapsed)}`,
      );
  }

  /** A key as one `input keyevent`: on press, or on the up of a down/up pair. */
  async key(keycode: number, action: "down" | "up" | "press"): Promise<void> {
    if (action === "down") return;
    await this.shell(`input keyevent ${keycode}`);
  }

  async text(text: string): Promise<void> {
    if (!asciiText.test(text))
      throw degradedError(
        "CAPABILITY_UNSUPPORTED",
        "non-ASCII text in snapshot mode",
        "截图模式下只能输入英文字符",
      );
    if (text.length > 0) await this.shell(inputTextCommand(text));
  }
}
