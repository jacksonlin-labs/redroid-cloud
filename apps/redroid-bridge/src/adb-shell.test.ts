import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { describe, expect, it } from "vitest";

import {
  adbHostMessage,
  adbShellService,
  AdbPtySession,
  encodeShellFrame,
  isLoopbackAdbSerial,
  readAdbStatus,
  SHELL_ID_EXIT,
  SHELL_ID_STDERR,
  SHELL_ID_STDOUT,
  SHELL_ID_WINDOW_SIZE_CHANGE,
  ShellFrameDecoder,
  windowSizeChangePayload,
} from "./adb-shell.js";

/** Stands in for the adb server so the handshake can be driven byte by byte. */
class FakeSocket extends EventEmitter {
  readonly writes: Buffer[] = [];
  destroyed = false;
  private pausedState = false;

  write(chunk: Buffer) {
    this.writes.push(Buffer.from(chunk));
    return true;
  }
  destroy() {
    this.destroyed = true;
    return this;
  }
  setNoDelay() {
    return this;
  }
  pause() {
    this.pausedState = true;
    return this;
  }
  resume() {
    this.pausedState = false;
    return this;
  }
  isPaused() {
    return this.pausedState;
  }

  /** The service request, i.e. everything written after the transport request. */
  requests() {
    return this.writes
      .filter((chunk) => /^[0-9a-f]{4}/.test(chunk.subarray(0, 4).toString()))
      .map((chunk) => chunk.subarray(4).toString("utf8"));
  }
  frames() {
    return this.writes
      .filter((chunk) => chunk.length >= 5 && chunk.readUInt32LE(1) >= 0)
      .filter((chunk) => chunk.length === 5 + chunk.readUInt32LE(1));
  }
}

const OKAY = Buffer.from("OKAY", "ascii");

const openSession = async (
  serial = "127.0.0.1:5555",
  onSocket?: (socket: FakeSocket) => void,
) => {
  const socket = new FakeSocket();
  const opening = AdbPtySession.open({
    host: "127.0.0.1",
    port: 5038,
    serial,
    rows: 24,
    cols: 80,
    createSocket: () => socket as unknown as Socket,
  });
  socket.emit("connect");
  if (onSocket) onSocket(socket);
  else {
    socket.emit("data", OKAY); // host:transport
    socket.emit("data", OKAY); // shell service
  }
  return { socket, session: await opening };
};

describe("adb host protocol", () => {
  it("prefixes requests with a four digit hex length", () => {
    expect(adbHostMessage("host:transport:127.0.0.1:5555").toString()).toBe(
      "001dhost:transport:127.0.0.1:5555",
    );
    expect(adbHostMessage("a").toString()).toBe("0001a");
  });

  it("asks for an interactive PTY rather than a one-shot command", () => {
    expect(adbShellService("xterm-256color")).toBe(
      "shell,v2,TERM=xterm-256color,pty:",
    );
  });

  it("refuses a TERM that could inject extra service arguments", () => {
    expect(() => adbShellService("xterm,v2,raw:rm -rf /")).toThrow(
      "unsupported TERM",
    );
    expect(() => adbShellService("")).toThrow("unsupported TERM");
  });

  it("reads OKAY and hands back the bytes that followed it", () => {
    const reply = readAdbStatus(Buffer.concat([OKAY, Buffer.from("tail")]));

    expect(reply).toEqual({ status: "ok", rest: Buffer.from("tail") });
  });

  it("waits for the whole reply instead of guessing", () => {
    expect(readAdbStatus(Buffer.from("OK")).status).toBe("pending");
    expect(readAdbStatus(Buffer.from("FAIL0012")).status).toBe("pending");
  });

  it("surfaces the reason an adb request failed", () => {
    const reply = readAdbStatus(Buffer.from("FAIL000edevice offline"));

    expect(reply).toEqual({ status: "failed", reason: "device offline" });
  });

  it("treats an unknown status as a failure rather than payload", () => {
    expect(readAdbStatus(Buffer.from("WHAT....")).status).toBe("failed");
  });
});

describe("adb serial allowlist", () => {
  it("accepts the loopback endpoints the Controller publishes", () => {
    expect(isLoopbackAdbSerial("127.0.0.1:5555")).toBe(true);
    expect(isLoopbackAdbSerial("127.0.0.1:65535")).toBe(true);
  });

  it("refuses anything that would dial off the loopback", () => {
    for (const serial of [
      "10.0.0.5:5555",
      "localhost:5555",
      "127.0.0.1:80",
      "127.0.0.1:5555 ",
      "127.0.0.1",
      "emulator-5554",
      "127.0.0.1:5555\n127.0.0.1:5556",
    ])
      expect(isLoopbackAdbSerial(serial)).toBe(false);
  });
});

describe("shell protocol v2 framing", () => {
  it("encodes an id, a little endian length and the payload", () => {
    const frame = encodeShellFrame(SHELL_ID_STDOUT, Buffer.from("hi"));

    expect([...frame]).toEqual([1, 2, 0, 0, 0, 0x68, 0x69]);
  });

  it("sends window sizes the way adb does", () => {
    expect(windowSizeChangePayload(24, 80).toString()).toBe("24x80,0x0\0");
  });

  it("reassembles a frame split across reads", () => {
    const decoder = new ShellFrameDecoder();
    const frame = encodeShellFrame(SHELL_ID_STDOUT, Buffer.from("hello"));

    expect(decoder.push(frame.subarray(0, 3))).toEqual([]);
    expect(decoder.push(frame.subarray(3, 6))).toEqual([]);
    expect(decoder.push(frame.subarray(6))).toEqual([
      { id: SHELL_ID_STDOUT, payload: Buffer.from("hello") },
    ]);
  });

  it("yields every frame coalesced into one read", () => {
    const decoder = new ShellFrameDecoder();

    expect(
      decoder.push(
        Buffer.concat([
          encodeShellFrame(SHELL_ID_STDOUT, Buffer.from("a")),
          encodeShellFrame(SHELL_ID_STDERR, Buffer.from("b")),
          encodeShellFrame(SHELL_ID_EXIT, Buffer.from([7])),
        ]),
      ),
    ).toEqual([
      { id: SHELL_ID_STDOUT, payload: Buffer.from("a") },
      { id: SHELL_ID_STDERR, payload: Buffer.from("b") },
      { id: SHELL_ID_EXIT, payload: Buffer.from([7]) },
    ]);
  });

  it("keeps a trailing partial frame for the next read", () => {
    const decoder = new ShellFrameDecoder();
    const complete = encodeShellFrame(SHELL_ID_STDOUT, Buffer.from("a"));
    const partial = encodeShellFrame(SHELL_ID_STDOUT, Buffer.from("bc"));

    expect(
      decoder.push(Buffer.concat([complete, partial.subarray(0, 6)])),
    ).toHaveLength(1);
    expect(decoder.push(partial.subarray(6))).toEqual([
      { id: SHELL_ID_STDOUT, payload: Buffer.from("bc") },
    ]);
  });

  it("refuses a length that would buffer without bound", () => {
    const decoder = new ShellFrameDecoder();
    const header = Buffer.alloc(5);
    header.writeUInt8(SHELL_ID_STDOUT, 0);
    header.writeUInt32LE(0xffffffff, 1);

    expect(() => decoder.push(header)).toThrow("too large");
  });
});

describe("adb PTY session", () => {
  it("refuses a non-loopback serial before opening a socket", async () => {
    await expect(
      AdbPtySession.open({
        host: "127.0.0.1",
        port: 5038,
        serial: "10.0.0.5:5555",
        rows: 24,
        cols: 80,
        createSocket: () => {
          throw new Error("must not connect");
        },
      }),
    ).rejects.toThrow("loopback");
  });

  it("selects the transport then asks for the shell service", async () => {
    const { socket } = await openSession();

    expect(socket.requests()).toEqual([
      "host:transport:127.0.0.1:5555",
      "shell,v2,TERM=xterm-256color,pty:",
    ]);
  });

  it("rejects when adb cannot reach the device", async () => {
    const socket = new FakeSocket();
    const opening = AdbPtySession.open({
      host: "127.0.0.1",
      port: 5038,
      serial: "127.0.0.1:5555",
      rows: 24,
      cols: 80,
      createSocket: () => socket as unknown as Socket,
    });
    socket.emit("connect");
    socket.emit("data", Buffer.from("FAIL000edevice offline"));

    await expect(opening).rejects.toThrow("device offline");
    expect(socket.destroyed).toBe(true);
  });

  it("survives both handshake replies arriving in one read", async () => {
    const { socket, session } = await openSession("127.0.0.1:5555", (fake) => {
      fake.emit(
        "data",
        Buffer.concat([
          OKAY,
          OKAY,
          encodeShellFrame(SHELL_ID_STDOUT, Buffer.from("ready\n")),
        ]),
      );
    });
    const output: string[] = [];
    session.listen({
      onData: (text) => output.push(text),
      onExit: () => undefined,
      onError: () => undefined,
    });

    expect(socket.requests()).toHaveLength(2);
    // Output that arrived with the handshake is replayed, not dropped.
    expect(output).toEqual(["ready\n"]);
  });

  it("announces the window size as soon as a listener attaches", async () => {
    const { socket, session } = await openSession();
    session.listen({
      onData: () => undefined,
      onExit: () => undefined,
      onError: () => undefined,
    });

    expect(socket.frames()).toEqual([
      encodeShellFrame(
        SHELL_ID_WINDOW_SIZE_CHANGE,
        windowSizeChangePayload(24, 80),
      ),
    ]);
  });

  it("writes stdin as frames and resizes on demand", async () => {
    const { socket, session } = await openSession();
    session.listen({
      onData: () => undefined,
      onExit: () => undefined,
      onError: () => undefined,
    });
    socket.writes.length = 0;
    session.write("ls\n");
    session.resize(40, 120);

    expect(socket.frames()).toEqual([
      encodeShellFrame(0, Buffer.from("ls\n")),
      encodeShellFrame(
        SHELL_ID_WINDOW_SIZE_CHANGE,
        windowSizeChangePayload(40, 120),
      ),
    ]);
  });

  it("joins a multi-byte character split across frames", async () => {
    const { socket, session } = await openSession();
    const output: string[] = [];
    session.listen({
      onData: (text) => output.push(text),
      onExit: () => undefined,
      onError: () => undefined,
    });
    const encoded = Buffer.from("中", "utf8");
    socket.emit(
      "data",
      encodeShellFrame(SHELL_ID_STDOUT, encoded.subarray(0, 1)),
    );
    socket.emit("data", encodeShellFrame(SHELL_ID_STDOUT, encoded.subarray(1)));

    expect(output.join("")).toBe("中");
  });

  it("reports the exit code and tears the socket down", async () => {
    const { socket, session } = await openSession();
    const exits: number[] = [];
    session.listen({
      onData: () => undefined,
      onExit: (code) => exits.push(code),
      onError: () => undefined,
    });
    socket.emit("data", encodeShellFrame(SHELL_ID_EXIT, Buffer.from([127])));

    expect(exits).toEqual([127]);
    expect(socket.destroyed).toBe(true);
  });

  it("pauses and resumes the socket so back-pressure reaches the device", async () => {
    const { session } = await openSession();

    session.pause();
    expect(session.paused).toBe(true);
    session.resume();
    expect(session.paused).toBe(false);
  });

  it("stops writing once the session is destroyed", async () => {
    const { socket, session } = await openSession();
    session.listen({
      onData: () => undefined,
      onExit: () => undefined,
      onError: () => undefined,
    });
    session.destroy();
    socket.writes.length = 0;
    session.write("ignored");

    expect(socket.writes).toEqual([]);
  });
});
