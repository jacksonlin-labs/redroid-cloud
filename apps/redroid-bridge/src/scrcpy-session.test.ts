import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { describe, expect, it } from "vitest";

import { encodeSyncSend, SYNC_REGULAR_FILE_MODE } from "./adb-sync.js";
import {
  buildScrcpyStartCommand,
  LOCALABSTRACT_RETRY_LIMIT,
  openScrcpyControlSession,
  openScrcpySession,
  parseScrcpySessionHeader,
  parseScrcpyVideoPrelude,
  SCRCPY_VERSION,
  scrcpyRemoteJar,
} from "./scrcpy-session.js";

/** Stands in for the adb server so push, shell and localabstract can be driven. */
class FakeSocket extends EventEmitter {
  readonly writes: Buffer[] = [];
  destroyed = false;
  connecting = false;

  constructor(private readonly adb: FakeAdb) {
    super();
  }

  write(chunk: Buffer) {
    this.writes.push(Buffer.from(chunk));
    this.adb.handleWrite(this, chunk);
    return true;
  }

  destroy() {
    this.destroyed = true;
    return this;
  }

  setNoDelay() {
    return this;
  }

  hostServices() {
    return this.writes
      .filter((chunk) => /^[0-9a-f]{4}/.test(chunk.subarray(0, 4).toString()))
      .map((chunk) => chunk.subarray(4).toString("utf8"));
  }
}

const OKAY = Buffer.from("OKAY", "ascii");
const syncOkay = Buffer.concat([Buffer.from("OKAY", "ascii"), Buffer.alloc(4)]);
const failClosed = Buffer.from("FAIL0006closed", "ascii");

class FakeAdb {
  readonly sockets: FakeSocket[] = [];
  readonly services: string[] = [];
  readonly localabstract: string[] = [];
  shellSocket: FakeSocket | null = null;
  videoSocket: FakeSocket | null = null;
  audioSocket: FakeSocket | null = null;
  controlSocket: FakeSocket | null = null;
  sdkOutput = "30\n";
  rejectAbstract = false;
  execShouldFail = false;

  createSocket = (): Socket => {
    const socket = new FakeSocket(this);
    this.sockets.push(socket);
    return socket as unknown as Socket;
  };

  handleWrite(socket: FakeSocket, chunk: Buffer) {
    if (socket.destroyed) return;
    const reply = (payload: Buffer, close = false) => {
      queueMicrotask(() => {
        if (socket.destroyed) return;
        socket.emit("data", payload);
        if (close) socket.emit("close");
      });
    };
    const host = parseHostMessage(chunk);
    if (host) {
      if (host.startsWith("host:transport:")) {
        reply(OKAY);
        return;
      }
      this.services.push(host);
      if (host.startsWith("exec:")) {
        if (this.execShouldFail) {
          reply(Buffer.from("FAIL0007offline"));
          return;
        }
        reply(Buffer.concat([OKAY, Buffer.from(this.sdkOutput)]), true);
        return;
      }
      if (host === "sync:") {
        reply(OKAY);
        return;
      }
      if (host.startsWith("shell:")) {
        this.shellSocket = socket;
        reply(OKAY);
        return;
      }
      if (host.startsWith("localabstract:")) {
        this.localabstract.push(host);
        if (this.rejectAbstract) {
          reply(failClosed);
          return;
        }
        const dummy =
          this.localabstract.length === 1
            ? Buffer.from([0x00])
            : Buffer.alloc(0);
        if (this.localabstract.length === 1) this.videoSocket = socket;
        else if (this.localabstract.length === 2) this.audioSocket = socket;
        else this.controlSocket = socket;
        reply(Buffer.concat([OKAY, dummy]));
        return;
      }
      return;
    }
    if (chunk.subarray(0, 4).toString("ascii") === "DONE") reply(syncOkay);
  }
}

const parseHostMessage = (chunk: Buffer): string | null => {
  if (chunk.length < 4) return null;
  const lengthText = chunk.subarray(0, 4).toString("ascii");
  if (!/^[0-9a-f]{4}$/.test(lengthText)) return null;
  const length = Number.parseInt(lengthText, 16);
  if (chunk.length !== 4 + length) return null;
  return chunk.subarray(4).toString("utf8");
};

const expectedCommand = (
  scid: string,
  audio: boolean,
  { video = true, clipboard = true } = {},
) =>
  [
    `CLASSPATH=/data/local/tmp/redroid-scrcpy-v4.1-${scid}.jar`,
    "app_process / com.genymobile.scrcpy.Server",
    SCRCPY_VERSION,
    `scid=${scid}`,
    "log_level=info",
    "tunnel_forward=true",
    `video=${video}`,
    "video_codec=h264",
    "max_size=1280",
    "video_bit_rate=4000000",
    "max_fps=30",
    `audio=${audio}`,
    "audio_codec=raw",
    "control=true",
    `clipboard_autosync=${clipboard}`,
    "send_device_meta=false",
    "send_dummy_byte=true",
    "stay_awake=false",
    "power_off_on_close=false",
    "power_on=true",
    "cleanup=true",
  ].join(" ");

const open = (adb: FakeAdb, extra?: { serial?: string; scid?: string }) =>
  openScrcpySession({
    host: "127.0.0.1",
    port: 5038,
    serial: extra?.serial ?? "127.0.0.1:5555",
    profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
    jarBytes: Buffer.from("jar"),
    scid: extra?.scid ?? "00a1b2c3",
    createSocket: adb.createSocket,
    sleep: async () => undefined,
  });

describe("buildScrcpyStartCommand", () => {
  it("adds video_encoder= after the profile, and refuses a name it cannot trust", () => {
    const command = buildScrcpyStartCommand({
      scid: "00a1b2c3",
      audio: false,
      profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
      videoEncoder: "OMX.google.h264.encoder",
    });
    expect(command).toContain(
      "max_fps=30 video_encoder=OMX.google.h264.encoder audio=false",
    );
    expect(() =>
      buildScrcpyStartCommand({
        scid: "00a1b2c3",
        audio: false,
        profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
        videoEncoder: "x;reboot",
      }),
    ).toThrow(/invalid video encoder name/);
  });

  it("matches 01 §5.1 word for word", () => {
    expect(
      buildScrcpyStartCommand({
        scid: "00a1b2c3",
        audio: true,
        profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
      }),
    ).toBe(expectedCommand("00a1b2c3", true));
  });
});

describe("openScrcpySession", () => {
  it("refuses a non-loopback serial before opening a socket", async () => {
    const adb = new FakeAdb();
    await expect(open(adb, { serial: "10.0.0.5:5555" })).rejects.toThrow(
      /loopback/,
    );
    expect(adb.sockets).toHaveLength(0);
  });

  it("pushes the jar to a versioned path of its own scid with mode 0644", async () => {
    const adb = new FakeAdb();
    await open(adb, { scid: "00a1b2c3" });
    const send = adb.sockets
      .flatMap((socket) => socket.writes)
      .find((chunk) => chunk.subarray(0, 4).toString("ascii") === "SEND");
    expect(scrcpyRemoteJar("00a1b2c3")).toBe(
      "/data/local/tmp/redroid-scrcpy-v4.1-00a1b2c3.jar",
    );
    expect(send?.subarray(8).toString("utf8")).toBe(
      encodeSyncSend(scrcpyRemoteJar("00a1b2c3"), SYNC_REGULAR_FILE_MODE)
        .subarray(8)
        .toString("utf8"),
    );
  });

  it("gives two sessions on one device two jar paths", async () => {
    const pushed = async (scid: string) => {
      const adb = new FakeAdb();
      const session = await open(adb, { scid });
      session.close();
      return adb.sockets
        .flatMap((socket) => socket.writes)
        .find((chunk) => chunk.subarray(0, 4).toString("ascii") === "SEND")
        ?.subarray(8)
        .toString("utf8");
    };
    const first = await pushed("00000001");
    const second = await pushed("00000002");
    expect(first).toContain("redroid-scrcpy-v4.1-00000001.jar");
    expect(second).toContain("redroid-scrcpy-v4.1-00000002.jar");
  });

  it("turns audio off when asked to, even on API 30+", async () => {
    const adb = new FakeAdb();
    const session = await openScrcpySession({
      host: "127.0.0.1",
      port: 5038,
      serial: "127.0.0.1:5555",
      profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
      jarBytes: Buffer.from("jar"),
      scid: "00a1b2c3",
      createSocket: adb.createSocket,
      sleep: async () => undefined,
      audio: false,
      clipboardAutosync: false,
    });
    expect(adb.services.find((service) => service.startsWith("shell:"))).toBe(
      `shell:${expectedCommand("00a1b2c3", false, { clipboard: false })}`,
    );
    expect(adb.localabstract).toHaveLength(2);
    expect(session.audio).toBeNull();
    session.close();
  });

  it("emits the 01 §5.1 start command on the shell service", async () => {
    const adb = new FakeAdb();
    await open(adb, { scid: "00a1b2c3" });
    const shell = adb.services.find((service) => service.startsWith("shell:"));
    expect(shell).toBe(`shell:${expectedCommand("00a1b2c3", true)}`);
  });

  it("opens localabstract sockets in video then audio then control order", async () => {
    const adb = new FakeAdb();
    const session = await open(adb, { scid: "00a1b2c3" });
    expect(adb.localabstract).toEqual([
      "localabstract:scrcpy_00a1b2c3",
      "localabstract:scrcpy_00a1b2c3",
      "localabstract:scrcpy_00a1b2c3",
    ]);
    const abstractOrder = adb.services.filter((service) =>
      service.startsWith("localabstract:"),
    );
    const shellIndex = adb.services.findIndex((service) =>
      service.startsWith("shell:"),
    );
    const firstAbstract = adb.services.findIndex((service) =>
      service.startsWith("localabstract:"),
    );
    expect(shellIndex).toBeGreaterThanOrEqual(0);
    expect(firstAbstract).toBeGreaterThan(shellIndex);
    expect(abstractOrder).toHaveLength(3);
    expect(session.audioEnabled).toBe(true);
    expect(session.audio).not.toBeNull();
    session.close();
  });

  it("skips the audio socket when SDK is below 30", async () => {
    const adb = new FakeAdb();
    adb.sdkOutput = "29\n";
    const session = await open(adb, { scid: "00a1b2c3" });
    expect(adb.services.find((service) => service.startsWith("shell:"))).toBe(
      `shell:${expectedCommand("00a1b2c3", false)}`,
    );
    expect(adb.localabstract).toHaveLength(2);
    expect(session.audioEnabled).toBe(false);
    expect(session.audio).toBeNull();
    session.close();
  });

  it("logs getprop failure, continues with audio=false, and does not swallow it", async () => {
    const adb = new FakeAdb();
    adb.execShouldFail = true;
    const logs: unknown[] = [];
    const session = await openScrcpySession({
      host: "127.0.0.1",
      port: 5038,
      serial: "127.0.0.1:5555",
      profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
      jarBytes: Buffer.from("jar"),
      scid: "00a1b2c3",
      createSocket: adb.createSocket,
      sleep: async () => undefined,
      log: (entry) => logs.push(entry),
    });
    expect(
      logs.some((entry) => JSON.stringify(entry).includes("bridge.scrcpy.log")),
    ).toBe(true);
    expect(session.audioEnabled).toBe(false);
    expect(adb.localabstract).toHaveLength(2);
    session.close();
  });

  it("discards the dummy byte on the first socket before handing the stream over", async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const leftover: Buffer[] = [];
    session.video.on("data", (chunk: Buffer) => leftover.push(chunk));
    adb.videoSocket?.emit("data", Buffer.from("h264"));
    expect(Buffer.concat(leftover).toString("ascii")).toBe("h264");
    session.close();
  });

  it("closes the shell socket when localabstract never appears", async () => {
    const adb = new FakeAdb();
    adb.rejectAbstract = true;
    await expect(open(adb)).rejects.toThrow(/timeout|localabstract/i);
    expect(adb.shellSocket?.destroyed).toBe(true);
    expect(adb.localabstract.length).toBe(LOCALABSTRACT_RETRY_LIMIT);
    expect(adb.sockets.filter((socket) => !socket.destroyed)).toHaveLength(0);
  });
});

describe("openScrcpyControlSession", () => {
  it("starts without video and opens only the control socket, which takes the dummy byte", async () => {
    const adb = new FakeAdb();
    const session = await openScrcpyControlSession({
      host: "127.0.0.1",
      port: 5038,
      serial: "127.0.0.1:5555",
      profile: { maxSize: 1280, bitRate: 4_000_000, maxFps: 30 },
      jarBytes: Buffer.from("jar"),
      scid: "00a1b2c3",
      createSocket: adb.createSocket,
      sleep: async () => undefined,
      audio: false,
    });
    expect(adb.services.find((service) => service.startsWith("shell:"))).toBe(
      `shell:${expectedCommand("00a1b2c3", false, { video: false })}`,
    );
    expect(adb.localabstract).toHaveLength(1);
    expect(session.video).toBeNull();
    expect(session.audio).toBeNull();
    // The fake sends the dummy byte on the first socket: here, control.
    const received: Buffer[] = [];
    session.control.on("data", (chunk: Buffer) => received.push(chunk));
    adb.videoSocket?.emit("data", Buffer.from([0x00, 0x00, 0x00, 0x00, 0x05]));
    expect(Buffer.concat(received)).toEqual(
      Buffer.from([0x00, 0x00, 0x00, 0x00, 0x05]),
    );
    session.close();
  });
});

describe("scrcpy v4.1 video prelude", () => {
  it("reads codec id and the first session packet width and height", () => {
    const session = Buffer.alloc(12);
    session[0] = 0x80;
    session.writeUInt32BE(720, 4);
    session.writeUInt32BE(1280, 8);
    const stream = Buffer.concat([Buffer.from("h264", "ascii"), session]);
    expect(parseScrcpyVideoPrelude(stream)).toEqual({
      codec: "h264",
      width: 720,
      height: 1280,
    });
    expect(parseScrcpySessionHeader(session)).toEqual({
      width: 720,
      height: 1280,
      clientResized: false,
    });
  });
});
