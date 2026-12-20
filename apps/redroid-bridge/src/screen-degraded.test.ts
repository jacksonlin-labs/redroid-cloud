import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdbExecutor } from "./adb-exec.js";
import {
  DegradedScreen,
  ENCODER_ERROR,
  pngSize,
  TAP_MAX_MS,
  TAP_MAX_PX,
} from "./screen-degraded.js";

const png = (width: number, height: number) => {
  const bytes = Buffer.alloc(33);
  bytes.writeUInt32BE(0x89504e47, 0);
  bytes.writeUInt32BE(0x0d0a1a0a, 4);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

const setup = (frame: Buffer = png(1080, 2400)) => {
  const commands: string[] = [];
  const sent: Buffer[] = [];
  let clock = 0;
  const executor = {
    runShell: async (_serial: string, command: string) => {
      commands.push(command);
      return {
        stdout: command === "screencap -p" ? frame : Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        exitCode: 0,
        truncated: false,
      };
    },
  } as unknown as AdbExecutor;
  const screen = new DegradedScreen({
    executor,
    serial: "127.0.0.1:56001",
    send: (bytes) => {
      sent.push(bytes);
      return true;
    },
    intervalMs: 20,
    now: () => clock,
  });
  return {
    screen,
    commands,
    sent,
    tick: (ms: number) => {
      clock += ms;
    },
    input: () => commands.filter((command) => command !== "screencap -p"),
  };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("ENCODER_ERROR", () => {
  it("matches every scrcpy 4.1 encoder failure 01 §5.3 lists, and the LAN wording", () => {
    for (const line of [
      "[server] ERROR: Capture/encoding error: java.lang.IllegalStateException",
      "[server] ERROR: Video encoding error",
      "[server] ERROR: Could not create video encoder for h264",
      "[server] ERROR: Could not create default video encoder for h264",
      "[server] ERROR: Video encoder 'OMX.sr.invalid' not found",
      "[server] ERROR: Video encoder 'OMX.sr.invalid' for h264 not found",
    ])
      expect(ENCODER_ERROR.test(line), line).toBe(true);
    for (const line of [
      "[server] INFO: Device: [Google] google Pixel 8 (Android 14)",
      "[server] INFO: Device clipboard set",
    ])
      expect(ENCODER_ERROR.test(line), line).toBe(false);
  });
});

describe("pngSize", () => {
  it("reads IHDR and refuses anything that is not a PNG", () => {
    expect(pngSize(png(576, 1280))).toEqual({ width: 576, height: 1280 });
    expect(pngSize(Buffer.from("not a png at all, not at all"))).toBeNull();
    expect(pngSize(Buffer.alloc(8))).toBeNull();
  });
});

describe("DegradedScreen", () => {
  it("sends a screencap PNG per interval until stopped", async () => {
    const t = setup();
    t.screen.start();
    await vi.waitFor(() => expect(t.sent.length).toBeGreaterThanOrEqual(3));
    t.screen.stop();
    const sent = t.sent.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(t.sent.length).toBe(sent);
    expect(t.screen.frameSize).toEqual({ width: 1080, height: 2400 });
  });

  it("does not send a capture that is not a PNG", async () => {
    const t = setup(Buffer.from("error: no display"));
    t.screen.start();
    await vi.waitFor(() => expect(t.screen.failures).toBeGreaterThan(1));
    t.screen.stop();
    expect(t.sent).toEqual([]);
  });

  it("refuses touches before the first snapshot", async () => {
    const t = setup();
    await expect(t.screen.touch("down", 0, 0.5, 0.5)).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
  });

  const ready = async () => {
    const t = setup();
    t.screen.start();
    await vi.waitFor(() => expect(t.sent.length).toBeGreaterThan(0));
    t.screen.stop();
    return t;
  };

  it("is a tap below 300 ms and 10 px, a swipe at either threshold", async () => {
    const t = await ready();
    // Just under both thresholds: a tap where it went down.
    await t.screen.touch("down", 0, 0.5, 0.5);
    t.tick(TAP_MAX_MS - 1);
    await t.screen.touch("up", 0, (540 + TAP_MAX_PX - 1) / 1079, 0.5);
    // Exactly 300 ms: a swipe.
    await t.screen.touch("down", 0, 0.5, 0.5);
    t.tick(TAP_MAX_MS);
    await t.screen.touch("up", 0, 0.5, 0.5);
    // Quick but 10 px away: a swipe.
    await t.screen.touch("down", 0, 0.5, 0.5);
    t.tick(10);
    await t.screen.touch("up", 0, (540 + TAP_MAX_PX) / 1079, 0.5);
    expect(t.input()).toEqual([
      "input tap 540 1200",
      "input swipe 540 1200 540 1200 300",
      "input swipe 540 1200 550 1200 50",
    ]);
  });

  it("ignores a second finger and sends nothing for a cancel", async () => {
    const t = await ready();
    await t.screen.touch("down", 0, 0, 0);
    await t.screen.touch("down", 1, 1, 1);
    await t.screen.touch("up", 1, 1, 1);
    await t.screen.touch("cancel", 0, 0, 0);
    expect(t.input()).toEqual([]);
  });

  it("sends one keyevent per press, and types only ASCII", async () => {
    const t = await ready();
    await t.screen.key(4, "down");
    await t.screen.key(4, "up");
    await t.screen.key(3, "press");
    await t.screen.text("100% ok");
    await expect(t.screen.text("hello 世界")).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
    expect(t.input()).toEqual([
      "input keyevent 4",
      "input keyevent 3",
      "input text '100%%%sok'",
    ]);
  });
});
