import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import type { DeviceSessionFactory, GroupBackend } from "./device-backend.js";
import { attachPhase4Gateway } from "./phase4-gateway.js";
import { Phase4UploadRegistry } from "./phase4-upload.js";
import { Phase5ContentRegistry } from "./phase5-content.js";
import { PlatformTicketClient } from "./platform-client.js";
import { until } from "./testing/fake-adb-server.js";

const ORIGIN = "https://platform.test";
const HOST = "platform.test";
const SESSION = "11111111-1111-4111-8111-111111111111";
const COOKIE = `__Host-redroid_session=${"m".repeat(43)}`;

const grantWith = (capabilities: string[]) => ({
  protocol: "redroid-control-v1",
  controlSessionId: SESSION,
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "instance-a",
  serial: "127.0.0.1:56001",
  capabilities,
  expiresAt: "2099-01-01T00:00:00.000Z",
  correlationId: "correlation-a",
});

const request = {
  fingerprint: "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf",
  title: "user@laptop",
  publicKey: "QAAAAA==",
  remoteAddress: "192.0.2.10",
};

const servers: Server[] = [];
const sockets: WebSocket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const server of servers.splice(0)) server.close();
});

const idle: GroupBackend = {
  handle: async () => ({}),
  close: async () => undefined,
};
const deviceSessions: DeviceSessionFactory = {
  open: async () => ({
    ready: {
      screen: { width: 1080, height: 2400, rotation: 0 },
      screenFormats: ["image/jpeg"],
    },
    groups: { commands: idle, screen: idle, "remote-adb": idle },
  }),
};

const gatewayWith = async (
  capabilities: string[],
  extra: Partial<Parameters<typeof attachPhase4Gateway>[0]> = {},
  platformValid: () => boolean = () => true,
) => {
  const server = createServer();
  servers.push(server);
  const directory = mkdtempSync(join(tmpdir(), "sr-t26-"));
  const gateway = attachPhase4Gateway({
    server,
    platform: new PlatformTicketClient({
      baseUrl: "https://platform.test",
      serviceKey: "service-key",
      fetch: async (url) =>
        String(url).includes("control-sessions:validate") && !platformValid()
          ? Response.json(
              {
                error: {
                  code: "CONTROL_SESSION_NOT_ACTIVE",
                  message: "控制会话已失效",
                },
              },
              { status: 409 },
            )
          : Response.json({
              data: String(url).includes("control-tickets:consume")
                ? grantWith(capabilities)
                : {},
            }),
    }),
    allowedOrigins: [ORIGIN],
    allowedHosts: [HOST],
    uploadRegistry: new Phase4UploadRegistry(directory),
    contentRegistry: new Phase5ContentRegistry(join(directory, "content")),
    deviceSessions,
    ...extra,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const events: Array<{ type: string; payload: unknown }> = [];
  const socket = new WebSocket(
    `ws://127.0.0.1:${address.port}/ws/v1/control/${SESSION}`,
    ["redroid-control-v1", "redroid-ticket.opaque-ticket"],
    { headers: { origin: ORIGIN, host: HOST, cookie: COOKIE } },
  );
  sockets.push(socket);
  socket.on("message", (data) =>
    events.push(JSON.parse(String(data)) as { type: string; payload: unknown }),
  );
  await until(() => events.some((event) => event.type === "session.ready"));
  return { gateway, socket, events };
};

describe("remote-ADB key confirmation on the control channel (SR-T26)", () => {
  it("shows the dialog on a channel that may use remote debugging", async () => {
    const { gateway, events } = await gatewayWith(["remote-debug"]);
    expect(gateway.confirmAdbKey(SESSION, request)).toBe(true);
    await until(() =>
      events.some((event) => event.type === "adb-key.confirmation-required"),
    );
    expect(
      events.find((event) => event.type === "adb-key.confirmation-required")
        ?.payload,
    ).toEqual(request);
  });

  it("does not ask a channel without the remote-debug capability", async () => {
    const { gateway, events } = await gatewayWith(["clipboard.read"]);
    expect(gateway.confirmAdbKey(SESSION, request)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      events.some((event) => event.type === "adb-key.confirmation-required"),
    ).toBe(false);
  });

  it("answers false for a session without a channel, and after it closes", async () => {
    const { gateway, socket } = await gatewayWith(["remote-debug"]);
    expect(
      gateway.confirmAdbKey("44444444-4444-4444-8444-444444444444", request),
    ).toBe(false);
    socket.close();
    await until(() => gateway.activeConnections() === 0);
    expect(gateway.confirmAdbKey(SESSION, request)).toBe(false);
  });

  it("tears the session's channel down as released (SR-T28, 03 §3.3)", async () => {
    const { gateway, socket } = await gatewayWith(["remote-debug"]);
    const closed = new Promise<number>((resolve) =>
      socket.on("close", (code) => resolve(code)),
    );
    expect(gateway.teardown(SESSION)).toBe(1);
    await expect(closed).resolves.toBe(4003);
    await until(() => gateway.activeConnections() === 0);
    expect(gateway.teardown(SESSION)).toBe(0);
  });

  it("takes its authority from the platform alone (SR-T28, SR-T37)", async () => {
    // Nothing but the platform is asked: the channel stays open while the
    // platform's grant check passes, and is revoked once it fails.
    let valid = true;
    const { socket } = await gatewayWith(
      ["remote-debug"],
      { validateIntervalMs: 20 },
      () => valid,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(socket.readyState).toBe(WebSocket.OPEN);
    const revoked = new Promise<number>((resolve) =>
      socket.on("close", (code) => resolve(code)),
    );
    valid = false;
    await expect(revoked).resolves.toBe(4003);
  });
});
