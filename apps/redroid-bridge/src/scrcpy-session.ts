/**
 * scrcpy-server v4.1 session: push the jar, start the process, and open
 * video / audio / control sockets in that order.
 *
 * Socket traffic stays on the Controller-published loopback adb server
 * (`REDROID_BRIDGE_ADB_HOST/PORT`, default 5038). Nothing here spawns `adb`.
 */

import { randomInt } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { connect as netConnect, type Socket } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { adbExecOut, isLoopbackAdbSerial } from "./adb-shell.js";
import { openAdbService } from "./adb-host.js";
import { adbSyncPush, SYNC_REGULAR_FILE_MODE } from "./adb-sync.js";

export const SCRCPY_VERSION = "4.1";
/**
 * Each session pushes its own jar (01 §5.3): a workbench screen and a
 * no-video clipboard session can run on one device at once, and a shared path
 * would be overwritten or deleted under the other. `cleanup=true` makes the
 * server delete the jar it was started from.
 */
export const scrcpyRemoteJar = (scid: string): string =>
  `/data/local/tmp/redroid-scrcpy-v${SCRCPY_VERSION}-${scid}.jar`;
export const LOCALABSTRACT_RETRY_MS = 100;
export const LOCALABSTRACT_RETRY_LIMIT = 50;
export const DEFAULT_SCRCPY_PROFILE = {
  maxSize: 1280,
  bitRate: 4_000_000,
  maxFps: 30,
} as const;

const DEFAULT_JAR = fileURLToPath(
  new URL("../../../third_party/scrcpy/scrcpy-server-v4.1", import.meta.url),
);

export type ScrcpyVideoProfile = {
  maxSize: number;
  bitRate: number;
  maxFps: number;
};

export type ScrcpyLogEntry = {
  event: "bridge.scrcpy.log";
  serial: string;
  scid?: string;
  line: string;
};

export type OpenScrcpySessionOptions = {
  host: string;
  port: number;
  serial: string;
  profile: ScrcpyVideoProfile;
  jarPath?: string;
  jarBytes?: Buffer;
  scid?: string;
  connectTimeoutMs?: number;
  createSocket?: (port: number, host: string) => Socket;
  sleep?: (ms: number) => Promise<void>;
  log?: (entry: ScrcpyLogEntry) => void;
  /** Absent: audio when the device is API 30 or later (the App default). */
  audio?: boolean;
  /** Default true: the device clipboard is pushed as CLIPBOARD messages. */
  clipboardAutosync?: boolean;
  /** scrcpy `video_encoder=`; absent lets the device pick. */
  videoEncoder?: string;
};

/** MediaCodec encoder names (`OMX.google.h264.encoder`, `c2.android.avc.encoder`). */
export const SCRCPY_ENCODER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type ScrcpySession = {
  scid: string;
  audioEnabled: boolean;
  sdk: number | null;
  video: Socket;
  audio: Socket | null;
  control: Socket;
  close: () => void;
};

/** A session without video: control (and optionally audio) only. */
export type ScrcpyControlSession = Omit<ScrcpySession, "video"> & {
  video: null;
};

export type ScrcpySessionHeader = {
  width: number;
  height: number;
  clientResized: boolean;
};

const adbError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const defaultLog = (entry: ScrcpyLogEntry) => {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
};

export const scrcpySocketName = (scid: string): string => `scrcpy_${scid}`;

export const randomScrcpyScid = (): string =>
  randomInt(1, 0x80000000).toString(16).padStart(8, "0");

export const buildScrcpyStartCommand = (input: {
  scid: string;
  audio: boolean;
  profile: ScrcpyVideoProfile;
  video?: boolean;
  clipboardAutosync?: boolean;
  videoEncoder?: string;
}): string => {
  // Validated here, not quoted: it lands on the server command line (05 §2).
  if (
    input.videoEncoder !== undefined &&
    !SCRCPY_ENCODER_NAME.test(input.videoEncoder)
  )
    throw adbError("ADB_TARGET_REJECTED", "invalid video encoder name");
  return [
    `CLASSPATH=${scrcpyRemoteJar(input.scid)}`,
    "app_process / com.genymobile.scrcpy.Server",
    SCRCPY_VERSION,
    `scid=${input.scid}`,
    "log_level=info",
    "tunnel_forward=true",
    `video=${input.video ?? true}`,
    "video_codec=h264",
    `max_size=${input.profile.maxSize}`,
    `video_bit_rate=${input.profile.bitRate}`,
    `max_fps=${input.profile.maxFps}`,
    ...(input.videoEncoder ? [`video_encoder=${input.videoEncoder}`] : []),
    `audio=${input.audio}`,
    "audio_codec=raw",
    "control=true",
    `clipboard_autosync=${input.clipboardAutosync ?? true}`,
    "send_device_meta=false",
    "send_dummy_byte=true",
    "stay_awake=false",
    "power_off_on_close=false",
    "power_on=true",
    "cleanup=true",
  ].join(" ");
};

const consumeDummyByte = async (
  socket: Socket,
  leftover: Buffer,
  timeoutMs: number,
): Promise<Buffer> => {
  if (leftover.length >= 1) return leftover.subarray(1);
  return new Promise<Buffer>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("data", onData);
      reject(adbError("ADB_UNAVAILABLE", "scrcpy dummy byte timed out"));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      clearTimeout(timer);
      socket.off("data", onData);
      if (chunk.length === 0) {
        reject(adbError("ADB_PROTOCOL_ERROR", "empty dummy byte read"));
        return;
      }
      resolve(chunk.subarray(1));
    };
    socket.once("data", onData);
  });
};

const replayLeftover = (socket: Socket, leftover: Buffer) => {
  if (leftover.length === 0) return;
  queueMicrotask(() => socket.emit("data", leftover));
};

const attachShellLogs = (
  socket: Socket,
  leftover: Buffer,
  log: (entry: ScrcpyLogEntry) => void,
  serial: string,
  scid: string,
) => {
  let carry = leftover.toString("utf8");
  const flush = (final = false) => {
    const parts = carry.split(/\r?\n/);
    carry = final ? "" : (parts.pop() ?? "");
    for (const line of parts) {
      if (line.length === 0) continue;
      log({ event: "bridge.scrcpy.log", serial, scid, line });
    }
  };
  socket.on("data", (chunk: Buffer) => {
    carry += chunk.toString("utf8");
    flush();
  });
  socket.on("close", () => flush(true));
  if (carry.length > 0) flush();
};

const probeSdk = async (
  options: OpenScrcpySessionOptions,
  log: (entry: ScrcpyLogEntry) => void,
): Promise<{ audioEnabled: boolean; sdk: number | null }> => {
  try {
    const raw = await adbExecOut({
      host: options.host,
      port: options.port,
      serial: options.serial,
      command: "getprop ro.build.version.sdk",
      maxBytes: 64,
      connectTimeoutMs: options.connectTimeoutMs,
      createSocket: options.createSocket,
    });
    const sdk = Number.parseInt(raw.toString("utf8").trim(), 10);
    if (!Number.isInteger(sdk))
      throw Object.assign(new Error("sdk is not an integer"), {
        code: "ADB_PROTOCOL_ERROR",
      });
    return { audioEnabled: sdk >= 30, sdk };
  } catch (error) {
    log({
      event: "bridge.scrcpy.log",
      serial: options.serial,
      line: `getprop ro.build.version.sdk failed: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    });
    return { audioEnabled: false, sdk: null };
  }
};

const pushJar = async (options: OpenScrcpySessionOptions, scid: string) => {
  const source = options.jarBytes
    ? (async function* () {
        yield options.jarBytes as Buffer;
      })()
    : createReadStream(options.jarPath ?? DEFAULT_JAR);
  await adbSyncPush({
    host: options.host,
    port: options.port,
    serial: options.serial,
    remotePath: scrcpyRemoteJar(scid),
    mode: SYNC_REGULAR_FILE_MODE,
    source,
    connectTimeoutMs: options.connectTimeoutMs,
    createSocket: options.createSocket,
  });
};

const openLocalabstract = async (
  options: OpenScrcpySessionOptions,
  scid: string,
  consumeDummy: boolean,
  sleep: (ms: number) => Promise<void>,
): Promise<Socket> => {
  const service = `localabstract:${scrcpySocketName(scid)}`;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < LOCALABSTRACT_RETRY_LIMIT; attempt++) {
    try {
      const opened = await openAdbService({
        host: options.host,
        port: options.port,
        serial: options.serial,
        service,
        createSocket: options.createSocket,
        connectTimeoutMs: options.connectTimeoutMs,
      });
      if (consumeDummy) {
        const rest = await consumeDummyByte(
          opened.socket,
          opened.leftover,
          options.connectTimeoutMs ?? 5_000,
        );
        replayLeftover(opened.socket, rest);
      } else replayLeftover(opened.socket, opened.leftover);
      return opened.socket;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await sleep(LOCALABSTRACT_RETRY_MS);
    }
  }
  throw adbError(
    "ADB_UNAVAILABLE",
    `localabstract:${scrcpySocketName(scid)} timed out: ${
      lastError?.message ?? "unknown error"
    }`,
  );
};

const openSession = async (
  options: OpenScrcpySessionOptions,
  video: boolean,
): Promise<ScrcpySession | ScrcpyControlSession> => {
  if (!isLoopbackAdbSerial(options.serial))
    throw adbError(
      "ADB_TARGET_REJECTED",
      "serial is not a loopback adb endpoint",
    );
  const log = options.log ?? defaultLog;
  const sleep = options.sleep ?? defaultSleep;
  const scid = options.scid ?? randomScrcpyScid();
  const sockets: Socket[] = [];
  const close = () => {
    for (const socket of sockets) socket.destroy();
  };

  try {
    const probed = await probeSdk(options, log);
    const audioEnabled = options.audio === false ? false : probed.audioEnabled;
    const sdk = probed.sdk;
    await pushJar(options, scid);
    const command = buildScrcpyStartCommand({
      scid,
      audio: audioEnabled,
      profile: options.profile,
      video,
      clipboardAutosync: options.clipboardAutosync ?? true,
      ...(options.videoEncoder ? { videoEncoder: options.videoEncoder } : {}),
    });
    const shell = await openAdbService({
      host: options.host,
      port: options.port,
      serial: options.serial,
      service: `shell:${command}`,
      createSocket: options.createSocket,
      connectTimeoutMs: options.connectTimeoutMs,
    });
    sockets.push(shell.socket);
    attachShellLogs(shell.socket, shell.leftover, log, options.serial, scid);

    // Sockets connect in scrcpy's order (video, audio, control); the dummy
    // byte arrives on whichever of them is opened first.
    let first = true;
    const next = async () => {
      const socket = await openLocalabstract(options, scid, first, sleep);
      first = false;
      sockets.push(socket);
      return socket;
    };
    const videoSocket = video ? await next() : null;
    const audio = audioEnabled ? await next() : null;
    const control = await next();

    const common = { scid, audioEnabled, sdk, audio, control, close };
    return videoSocket
      ? { ...common, video: videoSocket }
      : { ...common, video: null };
  } catch (error) {
    close();
    throw error;
  }
};

/** A screen session: video, control and (by default) audio. */
export const openScrcpySession = async (
  options: OpenScrcpySessionOptions,
): Promise<ScrcpySession> => {
  const session = await openSession(options, true);
  if (!session.video) throw adbError("ADB_PROTOCOL_ERROR", "no video socket");
  return { ...session, video: session.video };
};

/**
 * A session without video, for keys, text and clipboard while the screen is
 * off (01 §5.3). It is replaced by a video session once the screen opens.
 */
export const openScrcpyControlSession = async (
  options: OpenScrcpySessionOptions,
): Promise<ScrcpyControlSession> => {
  const session = await openSession(options, false);
  return { ...session, video: null };
};

export const parseScrcpySessionHeader = (
  header: Buffer,
): ScrcpySessionHeader => {
  if (header.length < 12)
    throw adbError("ADB_PROTOCOL_ERROR", "session header too short");
  const flags = header.readUInt8(0);
  const resize = header.readUInt8(3);
  if ((flags & 0x80) === 0)
    throw adbError("ADB_PROTOCOL_ERROR", "not a scrcpy session packet");
  return {
    width: header.readUInt32BE(4),
    height: header.readUInt32BE(8),
    clientResized: (resize & 1) === 1,
  };
};

export const parseScrcpyVideoPrelude = (
  stream: Buffer,
): { codec: string; width: number; height: number } => {
  if (stream.length < 16)
    throw adbError("ADB_PROTOCOL_ERROR", "video prelude too short");
  const codec = stream.subarray(0, 4).toString("ascii");
  const session = parseScrcpySessionHeader(stream.subarray(4, 16));
  return { codec, width: session.width, height: session.height };
};

const collectBytes = (
  socket: Socket,
  limit: number,
  timeoutMs: number,
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      cleanup();
      reject(
        adbError(
          "ADB_UNAVAILABLE",
          `timed out collecting ${limit} bytes (got ${size})`,
        ),
      );
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    const finish = () => {
      cleanup();
      resolve(Buffer.concat(chunks, size).subarray(0, limit));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(adbError("ADB_UNAVAILABLE", error.message));
    };
    const onClose = () => {
      cleanup();
      reject(
        adbError(
          "ADB_UNAVAILABLE",
          `socket closed after ${size} of ${limit} bytes`,
        ),
      );
    };
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= limit) finish();
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });

export type ScrcpyCaptureOptions = {
  host: string;
  port: number;
  serial: string;
  outDir: string;
  jarPath?: string;
  profile?: ScrcpyVideoProfile;
  videoBytes?: number;
  audioBytes?: number;
  collectTimeoutMs?: number;
  createSocket?: (port: number, host: string) => Socket;
  log?: (entry: ScrcpyLogEntry) => void;
};

export const runScrcpyCapture = async (
  options: ScrcpyCaptureOptions,
): Promise<{ codec: string; width: number; height: number }> => {
  const session = await openScrcpySession({
    host: options.host,
    port: options.port,
    serial: options.serial,
    profile: options.profile ?? DEFAULT_SCRCPY_PROFILE,
    jarPath: options.jarPath,
    createSocket: options.createSocket,
    log: options.log,
  });
  const videoLimit = options.videoBytes ?? 2 * 1024 * 1024;
  const audioLimit = options.audioBytes ?? 1 * 1024 * 1024;
  const collectTimeoutMs = options.collectTimeoutMs ?? 30_000;
  try {
    const video = collectBytes(session.video, videoLimit, collectTimeoutMs);
    const audio = session.audio
      ? collectBytes(session.audio, audioLimit, collectTimeoutMs)
      : Promise.resolve(Buffer.alloc(0));
    const [videoBytes, audioBytes] = await Promise.all([video, audio]);
    const prelude = parseScrcpyVideoPrelude(videoBytes);
    await mkdir(options.outDir, { recursive: true });
    await writeFile(
      path.join(options.outDir, "video-h264-standard.bin"),
      videoBytes,
    );
    await writeFile(path.join(options.outDir, "audio-raw.bin"), audioBytes);
    process.stdout.write(
      `codec=${prelude.codec} width=${prelude.width} height=${prelude.height}\n`,
    );
    return prelude;
  } finally {
    session.close();
  }
};

const argValue = (argv: string[], name: string): string | undefined => {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  return argv[index + 1];
};

export const runScrcpyCaptureCli = async (
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> => {
  const serial = argValue(argv, "--serial");
  if (!serial) {
    process.stderr.write(
      "usage: scrcpy-capture --serial 127.0.0.1:<port> [--out dir] [--jar path]\n",
    );
    return 2;
  }
  await runScrcpyCapture({
    host:
      argValue(argv, "--adb-host") ??
      env.REDROID_BRIDGE_ADB_HOST ??
      "127.0.0.1",
    port: Number(
      argValue(argv, "--adb-port") ?? env.REDROID_BRIDGE_ADB_PORT ?? 5038,
    ),
    serial,
    outDir:
      argValue(argv, "--out") ??
      fileURLToPath(
        new URL("../../../protocol/scrcpy-4.1/fixtures", import.meta.url),
      ),
    jarPath: argValue(argv, "--jar"),
  });
  return 0;
};

const isDirectRun = (): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  return fileURLToPath(import.meta.url) === path.resolve(entry);
};

if (isDirectRun() && process.argv.includes("--capture")) {
  const code = await runScrcpyCaptureCli(process.argv.slice(2));
  process.exit(code);
}
