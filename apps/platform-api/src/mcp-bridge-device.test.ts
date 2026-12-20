import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { encodePNG } from "@redroid/mcp-tools";

import { createBridgeDevicePort } from "./mcp-bridge-device.js";

/** Stands in for the bridge: records what was sent, replies how it is told. */
class FakeSocket extends EventEmitter {
  sent: string[] = [];
  closed = false;
  headers: Record<string, string> = {};
  protocols: string[] = [];
  url = "";
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

function harness(
  reply: (socket: FakeSocket, message: Record<string, unknown>) => void,
) {
  const sockets: FakeSocket[] = [];
  const port = createBridgeDevicePort({
    bridgeBaseUrl: "http://bridge.internal:7300",
    serviceKey: "k".repeat(48),
    sessionToken: "session-token",
    issueTicket: async () => ({
      ticket: "opaque",
      websocketPath: "/ws/v1/control/11111111-1111-4111-8111-111111111111",
    }),
    connect: (url, protocols, headers) => {
      const socket = new FakeSocket();
      socket.url = url;
      socket.protocols = protocols;
      socket.headers = headers;
      sockets.push(socket);
      // The bridge emits session.ready only after its worker is connected and
      // its message listener exists. The command has to wait for that.
      const deliver = socket.send.bind(socket);
      socket.send = (data: string) => {
        deliver(data);
        const message = JSON.parse(data) as Record<string, unknown>;
        if (message.type === "session.ping") return;
        reply(socket, message);
      };
      setImmediate(() => {
        socket.emit("open");
        socket.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              version: 1,
              type: "session.ready",
              payload: {},
            }),
          ),
        );
      });
      return socket as unknown as import("./ws-client.js").BridgeSocket;
    },
  });
  return { port, sockets };
}

const SESSION = "11111111-1111-4111-8111-111111111111";
const CONTENT = "44444444-4444-4444-8444-444444444444";
const PNG = encodePNG({
  width: 4,
  height: 6,
  pixels: Buffer.alloc(4 * 6 * 4, 90),
});

function contentHarness(
  handler: (url: string, init: RequestInit | undefined) => Response,
  options?: { bridgeBaseUrl?: string; publicBaseUrl?: string },
) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const port = createBridgeDevicePort({
    bridgeBaseUrl: options?.bridgeBaseUrl ?? "http://bridge.internal:7300",
    publicBaseUrl: options?.publicBaseUrl,
    serviceKey: "k".repeat(48),
    sessionToken: "session-token",
    issueTicket: async () => ({
      ticket: "opaque",
      websocketPath: `/ws/v1/control/${SESSION}`,
    }),
    connect: () => {
      throw new Error("content methods must not open the control channel");
    },
    fetch: async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      return handler(url, init);
    },
  });
  return { port, calls };
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const ackWith =
  (payload: Record<string, unknown>) =>
  (socket: FakeSocket, message: Record<string, unknown>) =>
    socket.emit(
      "message",
      Buffer.from(
        JSON.stringify({
          version: 1,
          type: "command.ack",
          replyTo: message.id,
          payload,
        }),
      ),
    );

describe("the bridge-backed device port", () => {
  it("dials the path the ticket was minted for, over ws, with both headers", async () => {
    const { port, sockets } = harness(ackWith({ output: "ok" }));
    await port.shell!("127.0.0.1:7401", "id", 5_000);

    const socket = sockets[0]!;
    // ws, not http - and the path comes from the bridge, not from string
    // building here.
    expect(socket.url).toBe(
      "ws://bridge.internal:7300/ws/v1/control/11111111-1111-4111-8111-111111111111",
    );
    expect(socket.protocols).toEqual([
      "redroid-control-v1",
      "redroid-ticket.opaque",
    ]);
    // The service door: a key instead of an Origin, and the session in a header
    // because a server has no cookie jar.
    expect(socket.headers["x-redroid-bridge-key"]).toBe("k".repeat(48));
    expect(socket.headers["x-redroid-session"]).toBe("session-token");
  });

  it("sends a versioned shell.command and returns its output", async () => {
    const { port, sockets } = harness(ackWith({ output: "Pixel 8" }));
    const result = await port.shell!("127.0.0.1:7401", "getprop", 5_000);

    const sent = JSON.parse(sockets[0]!.sent[0]!) as Record<string, unknown>;
    expect(sent).toMatchObject({
      version: 1,
      sequence: 1,
      type: "shell.command",
      payload: { command: "getprop", timeoutMs: 5_000 },
    });
    expect(String(sent.id)).toMatch(/^msg_[A-Za-z0-9]+$/);
    expect(result.stdout).toBe("Pixel 8");
    expect(sockets[0]!.closed).toBe(true);
  });

  // The bridge caps its own output. Passing a fragment along as if it were the
  // whole answer is the failure this exists to avoid.
  it("says so when the bridge truncated the output", async () => {
    const { port } = harness(ackWith({ output: "tail", truncated: true }));
    const result = await port.shell!("127.0.0.1:7401", "logcat -d", 5_000);
    expect(result.stdout).toContain("已截断");
    expect(result.stdout).toContain("tail");
  });

  it("surfaces a command.error with its code", async () => {
    const { port } = harness((socket, message) =>
      socket.emit(
        "message",
        Buffer.from(
          JSON.stringify({
            version: 1,
            type: "command.error",
            replyTo: message.id,
            error: { code: "CAPABILITY_UNSUPPORTED", message: "no" },
          }),
        ),
      ),
    );
    await expect(port.shell!("127.0.0.1:7401", "id", 5_000)).rejects.toThrow(
      /CAPABILITY_UNSUPPORTED/,
    );
  });

  // A reply meant for another request must not resolve this one.
  it("ignores a reply addressed to a different message", async () => {
    const { port } = harness((socket, message) => {
      socket.emit(
        "message",
        Buffer.from(
          JSON.stringify({
            type: "command.ack",
            replyTo: "msg_someone_else",
            payload: { output: "wrong" },
          }),
        ),
      );
      socket.emit(
        "message",
        Buffer.from(
          JSON.stringify({
            type: "command.ack",
            replyTo: message.id,
            payload: { output: "right" },
          }),
        ),
      );
    });
    const result = await port.shell!("127.0.0.1:7401", "id", 5_000);
    expect(result.stdout).toBe("right");
  });

  it("fails with BRIDGE_SESSION_NOT_READY when the session never becomes ready", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let socket!: FakeSocket;
      const port = createBridgeDevicePort({
        bridgeBaseUrl: "http://bridge.internal:7300",
        serviceKey: "k".repeat(48),
        sessionToken: "session-token",
        issueTicket: async () => ({
          ticket: "opaque",
          websocketPath: `/ws/v1/control/${SESSION}`,
        }),
        connect: () => {
          socket = new FakeSocket();
          setImmediate(() => socket.emit("open"));
          return socket as unknown as import("./ws-client.js").BridgeSocket;
        },
      });
      // shell() pads its own timeout by 5s; the ready deadline caps at 15s.
      const pending = port.shell!("127.0.0.1:7401", "id", 60_000);
      const outcome = expect(pending).rejects.toThrow(
        /^BRIDGE_SESSION_NOT_READY: .*15000ms.*命令 shell\.command 未发出/,
      );
      await vi.advanceTimersByTimeAsync(15_000);
      await outcome;
      expect(socket.sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send the command until the bridge says the session is ready", async () => {
    let socket!: FakeSocket;
    const port = createBridgeDevicePort({
      bridgeBaseUrl: "http://bridge.internal:7300",
      serviceKey: "k".repeat(48),
      sessionToken: "session-token",
      issueTicket: async () => ({
        ticket: "opaque",
        websocketPath: `/ws/v1/control/${SESSION}`,
      }),
      connect: () => {
        socket = new FakeSocket();
        setImmediate(() => socket.emit("open"));
        return socket as unknown as import("./ws-client.js").BridgeSocket;
      },
    });
    const pending = port.shell!("127.0.0.1:7401", "id", 5_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(socket.sent).toEqual([]);
    socket.emit(
      "message",
      Buffer.from(
        JSON.stringify({ version: 1, type: "session.ready", payload: {} }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(JSON.parse(socket.sent[0]!).type).toBe("shell.command");
    socket.emit(
      "message",
      Buffer.from(
        JSON.stringify({
          version: 1,
          type: "command.ack",
          replyTo: (JSON.parse(socket.sent[0]!) as { id: string }).id,
          payload: { output: "ok" },
        }),
      ),
    );
    await expect(pending).resolves.toMatchObject({ stdout: "ok" });
  });

  it("fails rather than hanging when the channel closes first", async () => {
    const { port } = harness((socket) =>
      socket.emit("close", 4009, Buffer.from("replaced")),
    );
    await expect(port.shell!("127.0.0.1:7401", "id", 5_000)).rejects.toThrow(
      /控制通道关闭/,
    );
  });

  it("round-trips the clipboard", async () => {
    const { port, sockets } = harness(ackWith({ text: "copied" }));
    expect(await port.clipboardGet!("127.0.0.1:7401")).toBe("copied");
    expect((JSON.parse(sockets[0]!.sent[0]!) as { type: string }).type).toBe(
      "clipboard.get",
    );

    const write = harness(ackWith({}));
    await write.port.clipboardSet!("127.0.0.1:7401", "text");
    expect(
      JSON.parse(write.sockets[0]!.sent[0]!) as Record<string, unknown>,
    ).toMatchObject({ type: "clipboard.set", payload: { text: "text" } });
  });

  // Local-path byte movers stay off this adapter. Content-channel methods are
  // how screenshots and transfers actually happen.
  it("offers no local-path operation that moves bytes", () => {
    const { port } = harness(ackWith({}));
    expect(port.execOut).toBeUndefined();
    expect(port.push).toBeUndefined();
    expect(port.pull).toBeUndefined();
    expect(port.install).toBeUndefined();
    expect(typeof port.captureScreenshot).toBe("function");
    expect(typeof port.pullContent).toBe("function");
    expect(typeof port.pushContent).toBe("function");
    expect(typeof port.installContent).toBe("function");
  });
});

describe("the bridge-backed device port content channel", () => {
  it("captures a screenshot over HTTP and reports the PNG's real pixel size", async () => {
    const downloadPath = `/bridge/v1/control/${SESSION}/content/${CONTENT}?token=abc`;
    const { port, calls } = contentHarness((url) => {
      if (url.endsWith("/screenshot"))
        return jsonResponse(201, {
          data: { id: CONTENT, downloadUrl: downloadPath, size: PNG.length },
        });
      if (url.includes(CONTENT))
        return new Response(Uint8Array.from(PNG), { status: 200 });
      return jsonResponse(404, { error: { code: "NOT_FOUND", message: url } });
    });

    const shot = await port.captureScreenshot!("127.0.0.1:7401", 5_000);
    expect(shot.width).toBe(4);
    expect(shot.height).toBe(6);
    expect(shot.contentId).toBe(CONTENT);
    expect(shot.downloadUrl).toBe("");
    expect(shot.downloadUrl).not.toContain("127.0.0.1");
    expect(calls[0]?.url).toBe(
      `http://bridge.internal:7300/bridge/v1/control/${SESSION}/screenshot`,
    );
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("x-redroid-bridge-key")).toBe("k".repeat(48));
    expect(headers.get("x-redroid-session")).toBe("session-token");
    expect(headers.get("authorization")).toBe("Redroid-Ticket opaque");
    expect(calls[1]?.url).toBe(`http://bridge.internal:7300${downloadPath}`);
  });

  it("hands the client a public URL and still fetches bytes from the bridge", async () => {
    const downloadPath = `/bridge/v1/control/${SESSION}/content/${CONTENT}?token=abc`;
    const publicBase = "https://192.168.10.144";
    const { port, calls } = contentHarness(
      (url) => {
        if (url.endsWith("/screenshot"))
          return jsonResponse(201, {
            data: { id: CONTENT, downloadUrl: downloadPath, size: PNG.length },
          });
        if (url.endsWith("/file/pull"))
          return jsonResponse(201, {
            data: { id: CONTENT, downloadUrl: downloadPath, size: 12 },
          });
        if (url.includes(CONTENT))
          return new Response(Uint8Array.from(PNG), { status: 200 });
        return jsonResponse(404, {
          error: { code: "NOT_FOUND", message: url },
        });
      },
      { publicBaseUrl: publicBase },
    );

    const shot = await port.captureScreenshot!("127.0.0.1:7401", 5_000);
    expect(shot.downloadUrl.startsWith(publicBase)).toBe(true);
    expect(shot.downloadUrl).toBe(`${publicBase}${downloadPath}`);
    expect(shot.downloadUrl).not.toContain("127.0.0.1");
    expect(calls[1]?.url).toBe(`http://bridge.internal:7300${downloadPath}`);

    const pulled = await port.pullContent!(
      "127.0.0.1:7401",
      "/sdcard/a.txt",
      5_000,
    );
    expect(pulled.downloadUrl.startsWith(publicBase)).toBe(true);
    expect(pulled.downloadUrl).toBe(`${publicBase}${downloadPath}`);
    expect(pulled.downloadUrl).toContain("token=abc");
  });

  it("does not return a loopback download URL when the public origin is unset", async () => {
    const downloadPath = `/bridge/v1/control/${SESSION}/content/${CONTENT}?token=abc`;
    const { port, calls } = contentHarness(
      (url) => {
        if (url.endsWith("/screenshot"))
          return jsonResponse(201, {
            data: { id: CONTENT, downloadUrl: downloadPath, size: PNG.length },
          });
        if (url.endsWith("/file/pull"))
          return jsonResponse(201, {
            data: { id: CONTENT, downloadUrl: downloadPath, size: 12 },
          });
        if (url.includes(CONTENT))
          return new Response(Uint8Array.from(PNG), { status: 200 });
        return jsonResponse(404, {
          error: { code: "NOT_FOUND", message: url },
        });
      },
      { bridgeBaseUrl: "http://127.0.0.1:3100" },
    );

    const shot = await port.captureScreenshot!("127.0.0.1:7401", 5_000);
    const pulled = await port.pullContent!(
      "127.0.0.1:7401",
      "/sdcard/a.txt",
      5_000,
    );
    expect(shot.downloadUrl).toBe("");
    expect(pulled.downloadUrl).toBe("");
    expect(`${shot.downloadUrl} ${pulled.downloadUrl}`).not.toContain(
      "127.0.0.1",
    );
    expect(calls[1]?.url).toBe(`http://127.0.0.1:3100${downloadPath}`);
  });

  it("pulls a file to a download URL and pushes / installs from a content id", async () => {
    const { port, calls } = contentHarness((url) => {
      if (url.endsWith("/file/pull"))
        return jsonResponse(201, {
          data: {
            id: CONTENT,
            downloadUrl: `/bridge/v1/control/${SESSION}/content/${CONTENT}?token=t`,
            size: 12,
          },
        });
      if (url.endsWith("/file/push"))
        return jsonResponse(201, {
          data: { path: "/sdcard/a.txt", size: 5, state: "uploaded" },
        });
      if (url.endsWith("/app/install"))
        return jsonResponse(201, {
          data: { state: "installed", output: "Success" },
        });
      return jsonResponse(404, { error: { code: "NOT_FOUND", message: url } });
    });

    const pulled = await port.pullContent!(
      "127.0.0.1:7401",
      "/sdcard/a.txt",
      5_000,
    );
    expect(pulled).toMatchObject({ id: CONTENT, size: 12 });
    expect(pulled.downloadUrl).toBe("");
    expect(pulled.downloadUrl).not.toContain("127.0.0.1");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      path: "/sdcard/a.txt",
    });

    expect(
      await port.pushContent!(
        "127.0.0.1:7401",
        "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        "/sdcard/a.txt",
        5_000,
      ),
    ).toBe("/sdcard/a.txt");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      contentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      path: "/sdcard/a.txt",
    });

    expect(
      await port.installContent!(
        "127.0.0.1:7401",
        "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        5_000,
      ),
    ).toBe("Success");
    expect(calls[2]?.url).toContain("/app/install");
  });

  it("surfaces a content-route error with its code", async () => {
    const { port } = contentHarness(() =>
      jsonResponse(403, {
        error: { code: "CAPABILITY_UNSUPPORTED", message: "no" },
      }),
    );
    await expect(
      port.captureScreenshot!("127.0.0.1:7401", 5_000),
    ).rejects.toThrow(/CAPABILITY_UNSUPPORTED/);
  });
});
