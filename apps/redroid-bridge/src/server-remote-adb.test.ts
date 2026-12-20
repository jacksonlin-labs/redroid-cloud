import type { Server } from "node:http";
import { createServer as createNetServer } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import type { DeviceInventory } from "./device-inventory.js";
import { BridgeStatus } from "./bridge-status.js";
import { deviceBanner, RemoteAdbRegistry } from "./remote-adb/registry.js";
import { createStfBridgeServer } from "./server.js";

const KEY = "k".repeat(40);
const SESSION = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000aa";

const freePort = async (): Promise<number> => {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
};

/** The bridge's own status and an empty 5038 device list. */
const baseline = () => ({
  status: new BridgeStatus({
    adb: { host: "127.0.0.1", port: 1 },
    probe: async () => undefined,
  }),
  inventory: {
    list: async () => [],
    get: async () => {
      throw new Error("no device");
    },
    batch: async () => {
      throw new Error("no device");
    },
  } as unknown as DeviceInventory,
});

const servers: Server[] = [];
const registries: RemoteAdbRegistry[] = [];
afterEach(async () => {
  for (const registry of registries.splice(0))
    for (const endpoint of registry.list())
      await registry.close(endpoint.controlSessionId);
  for (const server of servers.splice(0)) server.close();
});

const bridge = async (withRelay: boolean) => {
  const port = await freePort();
  const registry = new RemoteAdbRegistry({
    runtime: {
      bind: "127.0.0.1",
      ports: { min: port, max: port },
      publicHost: "redroid.example.com",
      maxConnections: 4,
    },
    adb: { host: "127.0.0.1", port: 1 },
    platform: {
      remoteAdbKeys: async () => ({ userId: USER, keys: [] }),
      remoteAdbAudit: async () => undefined,
    },
    readBanner: async () => deviceBanner(["a", "b", "c"]),
  });
  registries.push(registry);
  const server = createStfBridgeServer({
    ...baseline(),
    serviceKey: KEY,
    ...(withRelay ? { remoteAdb: registry } : {}),
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    key = KEY,
  ) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: await response.json() };
  };
  return { call, port };
};

const path = `/internal/v1/remote-adb/endpoints/${SESSION}`;

describe("remote-ADB endpoint routes (03 §3.4)", () => {
  it("opens, lists and closes an endpoint", async () => {
    const { call, port } = await bridge(true);
    const opened = await call("PUT", path, {
      serial: "127.0.0.1:5555",
      userId: USER,
      port,
    });
    expect(opened).toMatchObject({
      status: 200,
      json: {
        data: {
          controlSessionId: SESSION,
          endpoint: `redroid.example.com:${port}`,
          connections: 0,
        },
      },
    });
    const listed = await call("GET", "/internal/v1/remote-adb/endpoints");
    expect(listed.json.data.endpoints).toHaveLength(1);
    await expect(call("DELETE", path)).resolves.toMatchObject({
      status: 200,
      json: { data: { connections: 0 } },
    });
  });

  it("needs the service key", async () => {
    const { call } = await bridge(true);
    await expect(
      call(
        "GET",
        "/internal/v1/remote-adb/endpoints",
        undefined,
        "x".repeat(40),
      ),
    ).resolves.toMatchObject({ status: 401 });
  });

  it("answers 503 without a relay", async () => {
    const { call } = await bridge(false);
    await expect(
      call("GET", "/internal/v1/remote-adb/endpoints"),
    ).resolves.toMatchObject({
      status: 503,
      json: { error: { code: "FEATURE_DISABLED" } },
    });
  });

  it.each([
    [
      "an extra field",
      { serial: "127.0.0.1:5555", userId: USER, port: 7400, x: 1 },
    ],
    [
      "a non-uuid user",
      { serial: "127.0.0.1:5555", userId: "admin", port: 7400 },
    ],
    ["a string port", { serial: "127.0.0.1:5555", userId: USER, port: "7400" }],
  ])("refuses a body with %s", async (_name, body) => {
    const { call } = await bridge(true);
    await expect(call("PUT", path, body)).resolves.toMatchObject({
      status: 400,
      json: { error: { code: "VALIDATION_FAILED" } },
    });
  });

  it("maps registry errors to their status", async () => {
    const { call, port } = await bridge(true);
    await expect(
      call("PUT", path, {
        serial: "127.0.0.1:5555",
        userId: USER,
        port: port + 1,
      }),
    ).resolves.toMatchObject({
      status: 400,
      json: { error: { code: "VALIDATION_FAILED" } },
    });
    await expect(
      call("PUT", path, { serial: "10.0.0.2:5555", userId: USER, port }),
    ).resolves.toMatchObject({
      status: 403,
      json: { error: { code: "ADB_TARGET_REJECTED" } },
    });
  });

  it("does not route a malformed session id", async () => {
    const { call, port } = await bridge(true);
    await expect(
      call("PUT", "/internal/v1/remote-adb/endpoints/not-a-uuid", {
        serial: "127.0.0.1:5555",
        userId: USER,
        port,
      }),
    ).resolves.toMatchObject({ status: 404 });
  });
});

describe("teardown, the device list and the retired STF routes", () => {
  const start = async (
    options: Partial<Parameters<typeof createStfBridgeServer>[0]>,
  ) => {
    const server = createStfBridgeServer({
      ...baseline(),
      serviceKey: KEY,
      ...options,
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    return async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${KEY}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, json: await response.json() };
    };
  };

  it("tears down a session's channel, relay and stream (03 §3.3)", async () => {
    const closed: string[] = [];
    const call = await start({
      teardown: {
        channels: (id) => (closed.push(`channel:${id}`), 1),
        streams: (id) => (closed.push(`stream:${id}`), 0),
      },
    });
    await expect(
      call("POST", `/internal/v1/control-sessions/${SESSION}:teardown`, {}),
    ).resolves.toEqual({
      status: 200,
      json: { data: { channels: 1, remoteAdbConnections: 0, streams: 0 } },
    });
    expect(closed).toEqual([`channel:${SESSION}`, `stream:${SESSION}`]);
    await expect(
      call("POST", "/internal/v1/control-sessions/not-a-uuid:teardown", {}),
    ).resolves.toMatchObject({ status: 400 });
  });

  it("answers the device routes from the 5038 inventory (03 §3.2)", async () => {
    const device = {
      serial: "127.0.0.1:56000",
      present: true,
      ready: true,
      using: false,
      ownerRef: null,
      remoteConnect: false,
      remoteConnectEndpoint: null,
      observedAt: "2026-10-03T00:00:00.000Z",
      freshness: "fresh" as const,
    };
    const inventory = {
      list: async () => [device],
      get: async () => device,
      batch: async () => ({
        devices: [device],
        missingSerials: [],
        observedAt: device.observedAt,
        freshness: "fresh" as const,
      }),
    } as unknown as DeviceInventory;
    const call = await start({ inventory });
    await expect(call("GET", "/internal/v1/devices")).resolves.toMatchObject({
      status: 200,
      json: { data: { devices: [device] } },
    });
    await expect(
      call("GET", `/internal/v1/devices/${encodeURIComponent(device.serial)}`),
    ).resolves.toMatchObject({ status: 200, json: { data: device } });
    await expect(
      call("POST", "/internal/v1/devices:batch-status", {
        serials: [device.serial],
      }),
    ).resolves.toMatchObject({
      status: 200,
      json: { data: { devices: [device] } },
    });
  });

  it.each([
    ["POST", "/internal/v1/control-sessions"],
    ["DELETE", "/internal/v1/control-sessions"],
    ["POST", "/internal/v1/control-sessions:force-release"],
    ["POST", "/internal/v1/control-sessions/remote-adb"],
    ["POST", "/internal/v1/identities:ensure"],
    ["GET", "/internal/v1/identities"],
    ["POST", "/internal/v1/adb-keys"],
    ["DELETE", "/internal/v1/adb-keys"],
    ["DELETE", "/internal/v1/devices/127.0.0.1%3A56000:delete-stale"],
  ])("no longer routes the STF-only %s %s (SR-T37)", async (method, path) => {
    const call = await start({});
    await expect(
      call(method, path, method === "GET" ? undefined : {}),
    ).resolves.toMatchObject({
      status: 404,
      json: { error: { code: "RESOURCE_NOT_VISIBLE" } },
    });
  });

  it("reports health and an all-native backend without STF", async () => {
    const call = await start({});
    await expect(call("GET", "/health")).resolves.toMatchObject({
      status: 200,
      json: { data: { status: "healthy", circuit: "closed" } },
    });
    await expect(
      call("GET", "/internal/v1/capabilities"),
    ).resolves.toMatchObject({
      status: 200,
      json: {
        data: {
          dataPlane: "phase4-disabled",
          deviceBackend: { lease: "platform", remoteAdbPorts: null },
        },
      },
    });
  });
});
