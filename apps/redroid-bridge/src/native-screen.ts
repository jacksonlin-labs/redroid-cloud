/**
 * The screen group over scrcpy (01 §5.3). One scrcpy session per control
 * channel, started by the first `screen.configure {enabled:true}`; its H.264
 * packets go to the browser as binary frame v2 (03 §5), one packet per
 * WebSocket message.
 *
 * Forwarding rules, in order:
 * - config packets (SPS/PPS) are never dropped, and the latest is kept so a
 *   decoder that joins late gets one before its first keyframe;
 * - until a keyframe has been sent (session start, resume, or a drop), only
 *   config packets and keyframes are forwarded;
 * - with more than 1 MiB unsent on the socket, non-keyframes are dropped until
 *   the next keyframe; after 2 s of dropping the encoder is asked for one with
 *   RESET_VIDEO (at most once a second); after 10 s of backpressure the channel
 *   closes with 4013 slow_consumer, as for STF.
 *
 * `screen.configure {enabled:false}` keeps the session and stops forwarding;
 * enabling again sends RESET_VIDEO for a fresh keyframe. Size changes alone do
 * not restart anything: the session profile decides the resolution and the
 * browser scales.
 *
 * Input (01 §5.5) goes over the same session's control socket. Keys and text
 * that arrive before the screen opens start a session without video; the
 * first enable replaces it with a video session. Touches need video: scrcpy
 * maps positions against the current video size.
 *
 * When the encoder does not work (no keyframe 5 s after enabling, the video
 * socket ending, or an encoder error from scrcpy) the screen degrades to
 * snapshots (`screen-degraded.ts`, D5) and retries video every 30 s.
 */

import type { Phase4ClientMessage } from "@redroid/redroid-contract";

import { AdbExecutor } from "./adb-exec.js";
import type { AdbServer } from "./adb-host.js";
import {
  ACK_DEFERRED,
  type DeviceChannel,
  type GroupBackend,
  type SessionReadyInfo,
} from "./device-backend.js";
import {
  decodeDeviceMessages,
  injectKeycode,
  injectText,
  getClipboard,
  injectTouch,
  INJECT_TEXT_MAX_BYTES,
  resetVideo,
  setClipboard,
  VideoDemuxer,
  type DeviceMessage,
  type VideoEvent,
} from "./scrcpy-protocol.js";
import {
  DegradedScreen,
  DEGRADED_FRAME_INTERVAL_MS,
  ENCODER_ERROR,
} from "./screen-degraded.js";
import {
  openScrcpyControlSession,
  openScrcpySession,
  type OpenScrcpySessionOptions,
  type ScrcpyControlSession,
  type ScrcpySession,
  type ScrcpyVideoProfile,
} from "./scrcpy-session.js";

type Configure = Extract<Phase4ClientMessage, { type: "screen.configure" }>;
type Touch = Extract<Phase4ClientMessage, { type: "input.touch" }>;
type AnySession = ScrcpySession | ScrcpyControlSession;
type DegradeReason = "no-keyframe" | "socket-ended" | "encoder-log";
type Packet = Extract<VideoEvent, { kind: "packet" }>;

export const SCREEN_FORMAT = "video/h264";
export const FRAME_V2 = 0x02;
const FRAME_FLAG_CONFIG = 0x01;
const FRAME_FLAG_KEY = 0x02;
const FRAME_HEADER_BYTES = 20;

const screenError = (code: string, message: string, reason?: string) =>
  Object.assign(new Error(message), { code, ...(reason ? { reason } : {}) });

/** Binary frame v2 (03 §5): 20-byte big-endian header, then Annex-B. */
export const encodeScreenFrame = (
  packet: Pick<Packet, "config" | "key" | "pts" | "data">,
  width: number,
  height: number,
): Buffer => {
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + packet.data.length);
  frame[0] = FRAME_V2;
  frame[1] =
    (packet.config ? FRAME_FLAG_CONFIG : 0) | (packet.key ? FRAME_FLAG_KEY : 0);
  frame.writeUInt16BE(0, 2);
  frame.writeUInt32BE(width >>> 0, 4);
  frame.writeUInt32BE(height >>> 0, 8);
  frame.writeBigUInt64BE(packet.pts, 12);
  packet.data.copy(frame, FRAME_HEADER_BYTES);
  return frame;
};

/** The output of `wm size; settings get system user_rotation`. */
export const parseScreenInfo = (
  output: string,
): SessionReadyInfo["screen"] | null => {
  const size =
    /Override size:\s*(\d+)x(\d+)/.exec(output) ??
    /Physical size:\s*(\d+)x(\d+)/.exec(output);
  if (!size) return null;
  const width = Number(size[1]);
  const height = Number(size[2]);
  if (!(width > 0 && height > 0)) return null;
  // `null` (never rotated) and anything unexpected read as 0°.
  const index = Number(output.trim().split(/\r?\n/).at(-1)?.trim());
  const rotation = ([0, 90, 180, 270] as const)[index] ?? 0;
  return { width, height, rotation };
};

export const readScreenInfo = async (
  executor: AdbExecutor,
  serial: string,
): Promise<SessionReadyInfo["screen"]> => {
  const result = await executor.runShell(
    serial,
    "wm size; settings get system user_rotation",
    { timeoutMs: 10_000, maxBytes: 4 * 1024 },
  );
  const screen = parseScreenInfo(result.stdout.toString("utf8"));
  if (!screen)
    throw screenError(
      "ADB_PROTOCOL_ERROR",
      "wm size unreadable",
      "无法读取设备屏幕尺寸",
    );
  return screen;
};

/** Android keycodes for every key name the contract allows (03 §6). */
export const KEYCODES: Readonly<Record<string, number>> = {
  back: 4,
  home: 3,
  app_switch: 187,
  menu: 82,
  del: 67,
  tab: 61,
  enter: 66,
  escape: 111,
  dpad_left: 21,
  dpad_up: 19,
  dpad_right: 22,
  dpad_down: 20,
  forward_del: 112,
  power: 26,
  camera: 27,
  search: 84,
  switch_charset: 95,
  volume_up: 24,
  volume_down: 25,
  mute: 164,
  media_rewind: 89,
  media_previous: 88,
  media_play_pause: 85,
  media_stop: 86,
  media_next: 87,
  media_fast_forward: 90,
};

/** `input.touch.action` → scrcpy motion action; cancel is an up. */
const TOUCH_ACTION = { down: 0, up: 1, move: 2, cancel: 1 } as const;

/** Printable ASCII that INJECT_TEXT can type directly (else: paste). */
const typeable = (text: string) =>
  /^[\x20-\x7e]+$/.test(text) && text.length <= INJECT_TEXT_MAX_BYTES;

export interface NativeScreenOptions {
  adb: AdbServer;
  profile: ScrcpyVideoProfile;
  jarPath?: string;
  /** Injectable for tests; default to the real scrcpy sessions. */
  openSession?: (options: OpenScrcpySessionOptions) => Promise<ScrcpySession>;
  openControlSession?: (
    options: OpenScrcpySessionOptions,
  ) => Promise<ScrcpyControlSession>;
  /** Unsent bytes above which non-keyframes are dropped (1 MiB). */
  maxBufferedBytes?: number;
  /** Dropping this long asks for a keyframe (2 s). */
  resetAfterMs?: number;
  /** Minimum gap between two RESET_VIDEO (1 s). */
  resetIntervalMs?: number;
  /** Backpressure this long closes the channel (10 s). */
  slowConsumerMs?: number;
  /** How long the device has to acknowledge a clipboard write (5 s). */
  clipboardTimeoutMs?: number;
  /**
   * How long a clipboard read waits for the device (2 s). scrcpy answers
   * GET_CLIPBOARD with nothing at all when the clipboard is empty, so silence
   * on a session that is still open reads as an empty clipboard.
   */
  clipboardReadTimeoutMs?: number;
  /** Runs `cmd window user-rotation`; a real executor on `adb` by default. */
  executor?: AdbExecutor;
  /**
   * How long after a paste's ACK the old clipboard is put back (500 ms).
   * scrcpy acks once the clipboard is set and the PASTE key injected; the
   * app reads the clipboard when it handles that key, later.
   */
  pasteRestoreDelayMs?: number;
  /** scrcpy `video_encoder=` (REDROID_BRIDGE_SCREEN_ENCODER); device default when absent. */
  videoEncoder?: string;
  /** A video session that sent no keyframe this long after enabling degrades (5 s). */
  keyframeTimeoutMs?: number;
  /** How often snapshot mode tries video again (30 s). */
  videoRetryMs?: number;
  /** Snapshot interval in degraded mode (500 ms). */
  snapshotIntervalMs?: number;
}

type AckWaiter = {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class NativeScreen implements GroupBackend {
  private session: AnySession | null = null;
  private opening: { video: boolean; promise: Promise<AnySession> } | null =
    null;
  private demuxer = new VideoDemuxer();
  private forwarding = false;
  /** Waiting for a keyframe before anything but config is forwarded. */
  private needKey = true;
  /** Send the cached config ahead of the next keyframe. */
  private configPending = true;
  private config: Packet | null = null;
  private width = 0;
  private height = 0;
  private sizeAnnounced = false;
  private droppedFrames = 0;
  private droppingSince: number | null = null;
  private backpressureSince: number | null = null;
  private lastReset = Number.NEGATIVE_INFINITY;
  private firstFrameSent = false;
  private readonly openedAt = Date.now();
  private frames = 0;
  private bytes = 0;
  private reported = { frames: 0, bytes: 0, dropped: 0 };
  private closed = false;
  private readonly metricsTimer: ReturnType<typeof setInterval>;
  private readonly maxBuffered: number;
  private readonly resetAfterMs: number;
  private readonly resetIntervalMs: number;
  private readonly slowConsumerMs: number;
  private readonly clipboardTimeoutMs: number;
  private readonly clipboardReadTimeoutMs: number;
  /** Contacts that are down, with their last device position. */
  private readonly pressed = new Map<number, { x: number; y: number }>();
  private clipboardSequence = 0n;
  private readonly acks = new Map<bigint, AckWaiter>();
  /** The device clipboard as last read or written on this channel. */
  private lastClipboard: string | null = null;
  /** clipboard.get calls waiting for the next CLIPBOARD device message. */
  private clipboardReaders: Array<{
    resolve: (text: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private readonly executor: AdbExecutor;
  private readonly pasteRestoreDelayMs: number;
  /** Set while the screen is in snapshot mode (D5). */
  private degraded: DegradedScreen | null = null;
  /** The browser wants frames (the last screen.configure enabled them). */
  private wantScreen = false;
  private keyframeTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** A clipboard to put back after a paste, not yet written. */
  private restore: {
    session: AnySession;
    text: string;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(
    private readonly channel: DeviceChannel,
    private readonly options: NativeScreenOptions,
  ) {
    this.maxBuffered = options.maxBufferedBytes ?? 1024 * 1024;
    this.resetAfterMs = options.resetAfterMs ?? 2_000;
    this.resetIntervalMs = options.resetIntervalMs ?? 1_000;
    this.slowConsumerMs = options.slowConsumerMs ?? 10_000;
    this.clipboardTimeoutMs = options.clipboardTimeoutMs ?? 5_000;
    this.clipboardReadTimeoutMs = options.clipboardReadTimeoutMs ?? 2_000;
    this.executor = options.executor ?? new AdbExecutor(options.adb);
    this.pasteRestoreDelayMs = options.pasteRestoreDelayMs ?? 500;
    this.metricsTimer = setInterval(() => this.reportInterval(), 10_000);
    this.metricsTimer.unref?.();
  }

  stats() {
    return { droppedFrames: this.droppedFrames };
  }

  async handle(
    message: Phase4ClientMessage,
  ): Promise<Record<string, unknown> | typeof ACK_DEFERRED> {
    switch (message.type) {
      case "screen.configure":
        return this.configure(message);
      case "input.touch":
        return this.touch(message);
      case "input.key":
      case "input.keyboard":
        await this.key(message.payload.key, message.payload.action);
        return {};
      case "advanced-input.key":
        await this.key(message.payload.key, "press");
        await this.channel.audit("stf.control.advanced-input", {
          key: message.payload.key,
        });
        return {};
      case "input.text":
        await this.text(message.payload.text);
        return {};
      case "clipboard.get":
        this.flushRestore();
        return this.readClipboard();
      case "clipboard.set":
        this.flushRestore();
        await this.writeClipboard(
          await this.ensure(false),
          message.payload.text,
          false,
        );
        this.lastClipboard = message.payload.text;
        await this.channel.audit("stf.control.clipboard-write", {
          direction: "write",
          bytes: Buffer.byteLength(message.payload.text),
        });
        return {};
      case "device.rotate":
        await this.rotate(message.payload.rotation);
        return {};
      default:
        throw screenError(
          "CAPABILITY_UNSUPPORTED",
          `${message.type} is not native yet`,
          "该功能的原生实现尚未上线",
        );
    }
  }

  private configure(
    message: Configure,
  ): Record<string, unknown> | typeof ACK_DEFERRED {
    const { enabled, format } = message.payload;
    if (format !== SCREEN_FORMAT)
      throw screenError(
        "CAPABILITY_UNSUPPORTED",
        `screen format ${format} is not offered`,
        "该设备画面只提供 H.264，请刷新控制台后重试",
      );
    if (!enabled) {
      this.wantScreen = false;
      this.forwarding = false;
      this.clearKeyframeWatch();
      this.degraded?.stop();
      return { format: SCREEN_FORMAT };
    }
    this.wantScreen = true;
    if (this.degraded) {
      // Snapshots go on; an enable from the browser is also "retry video".
      this.degraded.start();
      this.retryVideo(0, true);
      return { format: SCREEN_FORMAT };
    }
    const session = this.session;
    if (session?.video) {
      if (!this.forwarding) this.resume(session, true);
      return { format: SCREEN_FORMAT };
    }
    void this.ensure(true)
      .then(
        (opened) => {
          if (!this.forwarding) this.resume(opened, false);
          this.channel.reply(message, { format: SCREEN_FORMAT });
        },
        (error: unknown) => this.channel.fail(message, error),
      )
      .catch(() => undefined);
    return ACK_DEFERRED;
  }

  /** Starts forwarding; a resumed session is asked for a fresh keyframe. */
  private resume(session: AnySession, askForKeyframe: boolean) {
    this.forwarding = true;
    this.needKey = true;
    this.configPending = true;
    if (askForKeyframe) this.requestKeyframe(session, true);
    this.watchKeyframe();
  }

  /** No keyframe within the timeout after enabling: the encoder is not working. */
  private watchKeyframe() {
    this.clearKeyframeWatch();
    this.keyframeTimer = setTimeout(() => {
      this.keyframeTimer = null;
      if (!this.closed && this.session?.video) this.degrade("no-keyframe");
    }, this.options.keyframeTimeoutMs ?? 5_000);
  }

  private clearKeyframeWatch() {
    if (this.keyframeTimer !== null) clearTimeout(this.keyframeTimer);
    this.keyframeTimer = null;
  }

  private requestKeyframe(session: AnySession, force = false) {
    const now = Date.now();
    if (!force && now - this.lastReset < this.resetIntervalMs) return;
    this.lastReset = now;
    session.control.write(resetVideo());
  }

  /**
   * The running session, or one being opened. Video is opened on demand; a
   * running session without video is replaced when video is needed, and is
   * good enough for keys and text otherwise.
   */
  private async ensure(video: boolean): Promise<AnySession> {
    for (;;) {
      if (this.closed)
        throw screenError("STF_WORKER_UNAVAILABLE", "channel closed");
      const session = this.session;
      if (session && (session.video || !video)) return session;
      if (session) {
        // No-video session, video wanted: scrcpy cannot add a video stream.
        this.drop(session, "replaced");
        continue;
      }
      if (this.opening) {
        if (this.opening.video || !video) return this.opening.promise;
        await this.opening.promise.catch(() => undefined);
        continue;
      }
      return this.open(video);
    }
  }

  private open(video: boolean): Promise<AnySession> {
    const options: OpenScrcpySessionOptions = {
      host: this.options.adb.host,
      port: this.options.adb.port,
      serial: this.channel.grant.serial,
      profile: this.options.profile,
      // The browser plays no audio. With autosync on, scrcpy answers
      // GET_CLIPBOARD with nothing (it only pushes changes), so it stays off
      // and the clipboard is read on demand.
      audio: false,
      clipboardAutosync: false,
      ...(this.options.jarPath ? { jarPath: this.options.jarPath } : {}),
      ...(this.options.adb.createSocket
        ? { createSocket: this.options.adb.createSocket }
        : {}),
      ...(video && this.options.videoEncoder
        ? { videoEncoder: this.options.videoEncoder }
        : {}),
      log: (entry) => {
        process.stdout.write(`${JSON.stringify(entry)}\n`);
        if (video && ENCODER_ERROR.test(entry.line))
          queueMicrotask(() => {
            if (!this.closed && !this.degraded) this.degrade("encoder-log");
          });
      },
    };
    const started: Promise<AnySession> = video
      ? (this.options.openSession ?? openScrcpySession)(options)
      : (this.options.openControlSession ?? openScrcpyControlSession)(options);
    const promise = started
      .then((session) => {
        if (this.closed) {
          session.close();
          throw screenError("STF_WORKER_UNAVAILABLE", "channel closed");
        }
        this.attach(session);
        return session;
      })
      .finally(() => {
        if (this.opening?.promise === promise) this.opening = null;
      });
    this.opening = { video, promise };
    return promise;
  }

  private attach(session: AnySession) {
    this.session = session;
    if (session.video) {
      const video = session.video;
      this.demuxer = new VideoDemuxer();
      this.sizeAnnounced = false;
      this.config = null;
      video.on("data", (chunk: Buffer) => this.onVideo(session, chunk));
      video.once("close", () => this.ended(session));
      video.once("error", () => this.ended(session));
    }
    let pending = Buffer.alloc(0);
    session.control.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      try {
        const decoded = decodeDeviceMessages(pending);
        pending = pending.subarray(decoded.consumed);
        for (const message of decoded.messages) this.onDeviceMessage(message);
      } catch {
        // An unknown device message: the stream cannot be resynchronised.
        pending = Buffer.alloc(0);
        this.ended(session);
      }
    });
    session.control.once("close", () => this.ended(session));
    session.control.once("error", () => this.ended(session));
  }

  private onDeviceMessage(message: DeviceMessage) {
    if (message.type === "clipboard") {
      this.lastClipboard = message.text;
      for (const reader of this.clipboardReaders.splice(0)) {
        clearTimeout(reader.timer);
        reader.resolve(message.text);
      }
    } else if (message.type === "ack-clipboard") {
      const waiter = this.acks.get(message.sequence);
      if (!waiter) return;
      this.acks.delete(message.sequence);
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  private onVideo(session: AnySession, chunk: Buffer) {
    if (session !== this.session) return;
    let events: VideoEvent[];
    try {
      events = this.demuxer.push(chunk);
    } catch {
      this.drop(session, "protocol");
      this.channel.emit("screen.error", {
        code: "ADB_PROTOCOL_ERROR",
        retryable: true,
      });
      return;
    }
    for (const event of events) {
      if (event.kind === "session") {
        const changed =
          event.width !== this.width || event.height !== this.height;
        this.width = event.width;
        this.height = event.height;
        if (!this.sizeAnnounced || changed)
          this.channel.emit("screen.control", {
            state: this.sizeAnnounced ? "updated" : "started",
            width: event.width,
            height: event.height,
            mode: "video",
          });
        this.sizeAnnounced = true;
      } else this.onPacket(session, event);
      if (session !== this.session) return;
    }
  }

  private onPacket(session: AnySession, packet: Packet) {
    if (packet.config) {
      this.config = packet;
      if (this.forwarding) {
        this.send(packet);
        this.configPending = false;
      }
      return;
    }
    if (!this.forwarding) return;
    const now = Date.now();
    const backlog = this.channel.bufferedAmount() > this.maxBuffered;
    if (backlog) this.backpressureSince ??= now;
    else this.backpressureSince = null;
    if (
      this.backpressureSince !== null &&
      now - this.backpressureSince >= this.slowConsumerMs
    ) {
      this.channel.close(4013, "slow_consumer");
      return;
    }
    if (!packet.key && (this.needKey || backlog)) {
      this.droppedFrames += 1;
      if (backlog) {
        this.needKey = true;
        this.droppingSince ??= now;
      }
      if (
        this.droppingSince !== null &&
        now - this.droppingSince >= this.resetAfterMs
      )
        this.requestKeyframe(session);
      return;
    }
    if (packet.key && this.configPending && this.config) this.send(this.config);
    this.configPending = false;
    this.send(packet);
    if (packet.key) {
      this.needKey = false;
      this.droppingSince = null;
      this.clearKeyframeWatch();
      if (this.degraded) this.recover();
      if (!this.firstFrameSent) {
        this.firstFrameSent = true;
        this.channel.metrics({
          event: "bridge.screen.first-frame",
          sessionId: this.channel.grant.controlSessionId,
          latencyMs: now - this.openedAt,
          backend: "native",
          format: SCREEN_FORMAT,
        });
      }
    }
  }

  private send(packet: Packet) {
    const frame = encodeScreenFrame(packet, this.width, this.height);
    if (this.channel.sendBinary(frame)) {
      if (!packet.config) this.frames += 1;
      this.bytes += frame.length;
    }
  }

  private async touch(message: Touch): Promise<Record<string, unknown>> {
    if (this.degraded) {
      const { action, contact, x, y } = message.payload;
      await this.degraded.touch(action, contact, x, y);
      return {};
    }
    const session = this.session;
    if (!session?.video || this.width === 0 || this.height === 0)
      throw screenError(
        "CAPABILITY_UNSUPPORTED",
        "touch needs a video session",
        "画面未开启，无法触控",
      );
    const { action, contact, pressure } = message.payload;
    if (action !== "down" && !this.pressed.has(contact))
      throw screenError("SEQUENCE_REPLAYED", "gesture missing");
    const x = Math.round(message.payload.x * (this.width - 1));
    const y = Math.round(message.payload.y * (this.height - 1));
    const lifted = action === "up" || action === "cancel";
    session.control.write(
      injectTouch(
        TOUCH_ACTION[action],
        BigInt(contact),
        x,
        y,
        this.width,
        this.height,
        lifted ? 0 : pressure,
      ),
    );
    if (lifted) this.pressed.delete(contact);
    else this.pressed.set(contact, { x, y });
    return {};
  }

  private async key(name: string, action: "down" | "up" | "press") {
    const keycode = KEYCODES[name];
    if (keycode === undefined)
      throw screenError("CAPABILITY_UNSUPPORTED", `no keycode for ${name}`);
    if (this.degraded) return this.degraded.key(keycode, action);
    const session = await this.ensure(false);
    if (action !== "up") session.control.write(injectKeycode(0, keycode, 0, 0));
    if (action !== "down")
      session.control.write(injectKeycode(1, keycode, 0, 0));
  }

  /**
   * Printable ASCII is typed; anything else is pasted through the clipboard
   * and the clipboard put back afterwards, as the App gateway does (it learns
   * the old content from autosync; here it is read first).
   */
  private async text(text: string) {
    if (text.length === 0) return;
    if (this.degraded) return this.degraded.text(text);
    const session = await this.ensure(false);
    if (typeable(text)) {
      session.control.write(injectText(text));
      return;
    }
    // What to put back afterwards: a restore still pending from the last
    // paste (the device holds pasted text now), else the device's current
    // content; no answer within 1 s falls back to what this channel last saw.
    let previous: string | null;
    if (this.restore && this.restore.session === session) {
      clearTimeout(this.restore.timer);
      previous = this.restore.text;
      this.restore = null;
    } else
      previous = await this.requestClipboard(session, 1_000).catch(
        () => this.lastClipboard,
      );
    await this.writeClipboard(session, text, true);
    this.lastClipboard = text;
    if (previous) {
      const restore = {
        session,
        text: previous,
        timer: setTimeout(() => {
          if (this.restore === restore) this.flushRestore();
        }, this.pasteRestoreDelayMs),
      };
      this.restore = restore;
    }
  }

  /** Writes a pending restore now (before a clipboard read/write or close). */
  private flushRestore() {
    const restore = this.restore;
    if (!restore) return;
    this.restore = null;
    clearTimeout(restore.timer);
    if (restore.session !== this.session) return;
    this.clipboardSequence += 1n;
    restore.session.control.write(
      setClipboard(this.clipboardSequence, false, restore.text),
    );
    this.lastClipboard = restore.text;
  }

  /** GET_CLIPBOARD and the CLIPBOARD message that answers it. */
  private async readClipboard(): Promise<Record<string, unknown>> {
    const session = await this.ensure(false);
    const text = await this.requestClipboard(
      session,
      this.clipboardReadTimeoutMs,
      "empty",
    );
    if (Buffer.byteLength(text) > 65_536)
      throw screenError("MESSAGE_TOO_LARGE", "clipboard too large");
    await this.channel.audit("stf.control.clipboard-read", {
      direction: "read",
    });
    return { text };
  }

  /**
   * `onSilence` decides what no answer means: `"empty"` for a read (scrcpy
   * sends nothing for an empty clipboard), `"fail"` where the caller has its
   * own fallback. A session that ended meanwhile always fails.
   */
  private requestClipboard(
    session: AnySession,
    timeoutMs: number,
    onSilence: "empty" | "fail" = "fail",
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const reader = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.clipboardReaders = this.clipboardReaders.filter(
            (waiting) => waiting !== reader,
          );
          if (onSilence === "empty" && session === this.session) {
            resolve("");
            return;
          }
          reject(
            screenError(
              "STF_COMMAND_FAILED",
              "clipboard not returned",
              "设备未返回剪贴板内容",
            ),
          );
        }, timeoutMs),
      };
      this.clipboardReaders.push(reader);
      session.control.write(getClipboard(0));
    });
  }

  /**
   * `cmd window user-rotation lock <0–3>` and a read-back: the device has to
   * report the rotation asked for. scrcpy then sends a new session meta and
   * the frame size follows on its own.
   */
  private async rotate(degrees: 0 | 90 | 180 | 270) {
    const index = [0, 90, 180, 270].indexOf(degrees);
    const result = await this.executor.runShell(
      this.channel.grant.serial,
      `cmd window user-rotation lock ${index}; settings get system user_rotation`,
      { timeoutMs: 10_000, maxBytes: 4 * 1024 },
    );
    const lines = result.stdout.toString("utf8").trim().split(/\r?\n/);
    const readBack = lines.at(-1)?.trim();
    if (readBack !== String(index))
      throw screenError(
        "STF_COMMAND_FAILED",
        `rotation read back ${readBack ?? "nothing"}, wanted ${index}`,
        "设备未切换到所请求的方向",
      );
  }

  /** SET_CLIPBOARD and wait for its ACK_CLIPBOARD. */
  private writeClipboard(
    session: AnySession,
    text: string,
    paste: boolean,
  ): Promise<void> {
    this.clipboardSequence += 1n;
    const sequence = this.clipboardSequence;
    const acked = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.acks.delete(sequence);
        reject(
          screenError(
            "STF_COMMAND_FAILED",
            "clipboard write not acknowledged",
            "设备未确认剪贴板写入",
          ),
        );
      }, this.clipboardTimeoutMs);
      this.acks.set(sequence, { resolve, reject, timer });
    });
    session.control.write(setClipboard(sequence, paste, text));
    return acked;
  }

  /** The session's sockets ended while it was supposed to run. */
  private ended(session: AnySession) {
    if (session !== this.session || this.closed) return;
    if (session.video) {
      this.degrade("socket-ended");
      return;
    }
    this.drop(session, "ended");
  }

  /**
   * Into snapshot mode (01 §5.3, D5): the video session goes, the browser is
   * told, snapshots start if it wants frames, and video is tried again later.
   */
  private degrade(reason: DegradeReason) {
    if (this.closed) return;
    this.clearKeyframeWatch();
    const session = this.session;
    if (session?.video) this.drop(session, reason);
    const first = !this.degraded;
    if (!this.degraded)
      this.degraded = new DegradedScreen({
        executor: this.executor,
        serial: this.channel.grant.serial,
        intervalMs:
          this.options.snapshotIntervalMs ?? DEGRADED_FRAME_INTERVAL_MS,
        // A snapshot is dropped, not queued, when the socket is backed up.
        send: (png) =>
          this.channel.bufferedAmount() <= this.maxBuffered &&
          this.channel.sendBinary(png),
      });
    if (first) {
      this.channel.metrics({
        event: "bridge.screen.degraded",
        sessionId: this.channel.grant.controlSessionId,
        reason,
      });
      this.channel.emit("screen.error", {
        code: "SCREEN_ENCODER_UNAVAILABLE",
        retryable: true,
      });
      this.channel.emit("screen.control", {
        state: "updated",
        mode: "degraded",
      });
    }
    if (this.wantScreen) this.degraded.start();
    this.retryVideo(this.options.videoRetryMs ?? 30_000);
  }

  /**
   * Tries video again after `delay`; a keyframe on it ends snapshot mode.
   * `now` replaces a retry already waiting (the browser asked to retry).
   */
  private retryVideo(delay: number, now = false) {
    if (this.opening?.video) return;
    if (this.retryTimer !== null) {
      if (!now) return;
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.closed || !this.degraded) return;
      void this.ensure(true)
        .then((session) => {
          if (this.wantScreen) this.resume(session, false);
          else this.watchKeyframe();
        })
        .catch(() => {
          if (this.degraded && !this.closed)
            this.retryVideo(this.options.videoRetryMs ?? 30_000);
        });
    }, delay);
  }

  /** Video works again: snapshots stop and the browser is told. */
  private recover() {
    this.degraded?.stop();
    this.degraded = null;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.channel.emit("screen.control", {
      state: "started",
      ...(this.width > 0 ? { width: this.width, height: this.height } : {}),
      mode: "video",
    });
  }

  private drop(session: AnySession, reason: string) {
    if (session === this.session) this.session = null;
    if (session.video) {
      this.forwarding = false;
      this.width = 0;
      this.height = 0;
    }
    this.pressed.clear();
    if (this.restore?.session === session) {
      clearTimeout(this.restore.timer);
      this.restore = null;
    }
    const ended = () =>
      screenError(
        "STF_COMMAND_FAILED",
        `scrcpy session ${reason}`,
        "设备画面会话已结束",
      );
    for (const reader of this.clipboardReaders.splice(0)) {
      clearTimeout(reader.timer);
      reader.reject(ended());
    }
    for (const [sequence, waiter] of this.acks) {
      clearTimeout(waiter.timer);
      waiter.reject(
        screenError(
          "STF_COMMAND_FAILED",
          `scrcpy session ${reason}`,
          "设备画面会话已结束",
        ),
      );
      this.acks.delete(sequence);
    }
    session.close();
  }

  private reportInterval() {
    const frames = this.frames - this.reported.frames;
    const bytes = this.bytes - this.reported.bytes;
    const dropped = this.droppedFrames - this.reported.dropped;
    this.reported = {
      frames: this.frames,
      bytes: this.bytes,
      dropped: this.droppedFrames,
    };
    this.channel.metrics({
      event: "bridge.screen.interval",
      sessionId: this.channel.grant.controlSessionId,
      fps: frames / 10,
      droppedFrames: dropped,
      bytes,
      mode: this.degraded ? "degraded" : "video",
      backend: "native",
    });
  }

  async close(_reason: string): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.metricsTimer);
    this.clearKeyframeWatch();
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.degraded?.stop();
    // Put the user's clipboard back before the session goes.
    this.flushRestore();
    const session = this.session;
    // Lift every contact first, so nothing stays pressed on the device.
    if (session?.video)
      for (const [contact, at] of this.pressed)
        session.control.write(
          injectTouch(
            1,
            BigInt(contact),
            at.x,
            at.y,
            this.width,
            this.height,
            0,
          ),
        );
    if (session) this.drop(session, "closed");
  }
}
