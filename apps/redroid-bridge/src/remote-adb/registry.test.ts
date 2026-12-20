import {
  constants as cryptoConstants,
  createPrivateKey,
  privateEncrypt,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import {
  shellFrame,
  startFakeAdbServer,
  until,
  type FakeAdbServer,
} from "../testing/fake-adb-server.js";
import { A_AUTH, A_CNXN } from "./constants.js";
import { encodePacket, PacketReader, type AdbPacket } from "./packet.js";
import {
  deviceBanner,
  remoteAddressHash,
  RemoteAdbRegistry,
  type RemoteAdbPlatform,
} from "./registry.js";

const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const USER = "00000000-0000-4000-8000-0000000000aa";
const SERIAL = "127.0.0.1:5555";
const registeredKey = readFileSync(
  new URL("../../fixtures/remote-adb/test-adbkey.pub", import.meta.url),
  "utf8",
).trim();

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
};

const fakePlatform = (userId = USER) => {
  const audits: Array<Parameters<RemoteAdbPlatform["remoteAdbAudit"]>[0]> = [];
  const platform: RemoteAdbPlatform = {
    remoteAdbKeys: async () => ({
      userId,
      keys: [{ fingerprint: "x", publicKey: registeredKey }],
    }),
    remoteAdbAudit: async (input) => {
      audits.push(input);
    },
  };
  return { platform, audits };
};

const registries: RemoteAdbRegistry[] = [];
const fakes: FakeAdbServer[] = [];
const blockers: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const registry of registries.splice(0))
    for (const endpoint of registry.list())
      await registry.close(endpoint.controlSessionId);
  for (const blocker of blockers.splice(0)) blocker.close();
  for (const fake of fakes.splice(0)) await fake.close();
});

const registryWith = async (
  options: {
    platform?: RemoteAdbPlatform;
    maxConnections?: number;
    ports?: number;
  } = {},
) => {
  const min = await freePort();
  const metrics: Array<Record<string, unknown>> = [];
  const registry = new RemoteAdbRegistry({
    runtime: {
      bind: "127.0.0.1",
      ports: { min, max: min + (options.ports ?? 0) },
      publicHost: "redroid.example.com",
      maxConnections: options.maxConnections ?? 4,
    },
    adb: { host: "127.0.0.1", port: 1 },
    platform: options.platform ?? fakePlatform().platform,
    readBanner: async () => deviceBanner(["redroid", "Pixel 8", "husky"]),
    metrics: (entry) => metrics.push(entry),
    now: () => new Date("2026-10-03T00:00:00Z"),
    confirmWaitMs: 2_000,
    confirmPollMs: 10,
  });
  registries.push(registry);
  return { registry, port: min, metrics };
};

const dial = (port: number) => {
  const socket = connect(port, "127.0.0.1");
  sockets.push(socket);
  const packets: AdbPacket[] = [];
  const reader = new PacketReader();
  let closed = false;
  socket.on("data", (chunk: Buffer) => packets.push(...reader.push(chunk)));
  socket.on("close", () => {
    closed = true;
  });
  socket.on("error", () => undefined);
  return { socket, packets, closed: () => closed };
};

/** Dials and signs the relay's token with the test key, as adb would. */
const authenticated = async (port: number) => {
  const client = dial(port);
  client.socket.write(
    encodePacket(A_CNXN, 0x01000001, 1 << 20, Buffer.from("host::\0")),
  );
  await until(() => client.packets.length === 1);
  const privateKey = createPrivateKey(
    readFileSync(
      new URL("../../fixtures/remote-adb/test-adbkey", import.meta.url),
    ),
  );
  client.socket.write(
    encodePacket(
      A_AUTH,
      2,
      0,
      privateEncrypt(
        { key: privateKey, padding: cryptoConstants.RSA_PKCS1_PADDING },
        Buffer.concat([
          Buffer.from("3021300906052b0e03021a05000414", "hex"),
          client.packets[0]!.data,
        ]),
      ),
    ),
  );
  await until(() => client.packets.some((packet) => packet.command === A_CNXN));
  return client;
};

describe("RemoteAdbRegistry.open", () => {
  it("opens a listener and reports the public endpoint", async () => {
    const { registry, port } = await registryWith();
    await expect(
      registry.open(SESSION, { serial: SERIAL, userId: USER, port }),
    ).resolves.toEqual({
      controlSessionId: SESSION,
      serial: SERIAL,
      port,
      endpoint: `redroid.example.com:${port}`,
      openedAt: "2026-10-03T00:00:00.000Z",
      connections: 0,
    });
    const client = dial(port);
    client.socket.write(
      encodePacket(A_CNXN, 0x01000001, 1 << 20, Buffer.from("host::\0")),
    );
    await until(() =>
      client.packets.some((packet) => packet.command === A_AUTH),
    );
  });

  it("is idempotent for the same session, serial and port", async () => {
    const { registry, port } = await registryWith();
    const first = await registry.open(SESSION, {
      serial: SERIAL,
      userId: USER,
      port,
    });
    const client = dial(port);
    await until(() => !client.socket.connecting);
    const again = await registry.open(SESSION, {
      serial: SERIAL,
      userId: USER,
      port,
    });
    expect(again).toEqual(first);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.closed()).toBe(false);
  });

  it("closes another session's endpoint on the same port first", async () => {
    const { registry, port } = await registryWith();
    await registry.open(OTHER, { serial: SERIAL, userId: USER, port });
    const client = dial(port);
    client.socket.write(
      encodePacket(A_CNXN, 0x01000001, 1 << 20, Buffer.from("host::\0")),
    );
    await until(() => client.packets.length === 1);
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port });
    await until(() => client.closed());
    expect(
      registry.list().map((endpoint) => endpoint.controlSessionId),
    ).toEqual([SESSION]);
  });

  it.each([
    ["a port outside the range", { port: 1023 }, "VALIDATION_FAILED", 400],
    [
      "a non-loopback serial",
      { serial: "192.168.1.5:5555" },
      "ADB_TARGET_REJECTED",
      403,
    ],
  ])("refuses %s", async (_name, change, code, status) => {
    const { registry, port } = await registryWith();
    await expect(
      registry.open(SESSION, { serial: SERIAL, userId: USER, port, ...change }),
    ).rejects.toMatchObject({ code, status });
    expect(registry.list()).toEqual([]);
  });

  it("answers ENDPOINT_NOT_ALLOWED when the port is taken by someone else", async () => {
    const { registry, port } = await registryWith();
    const blocker = createServer();
    blockers.push(blocker);
    await new Promise<void>((resolve) =>
      blocker.listen(port, "127.0.0.1", resolve),
    );
    await expect(
      registry.open(SESSION, { serial: SERIAL, userId: USER, port }),
    ).rejects.toMatchObject({ code: "ENDPOINT_NOT_ALLOWED", status: 409 });
    expect(registry.list()).toEqual([]);
  });

  it("answers ADB_UNAVAILABLE when the device banner cannot be read", async () => {
    const min = await freePort();
    const registry = new RemoteAdbRegistry({
      runtime: {
        bind: "127.0.0.1",
        ports: { min, max: min },
        publicHost: "h",
        maxConnections: 4,
      },
      adb: { host: "127.0.0.1", port: 1 },
      platform: fakePlatform().platform,
      readBanner: () => Promise.reject(new Error("offline")),
    });
    await expect(
      registry.open(SESSION, { serial: SERIAL, userId: USER, port: min }),
    ).rejects.toMatchObject({ code: "ADB_UNAVAILABLE", status: 503 });
  });
});

describe("RemoteAdbRegistry connections", () => {
  it("evicts the oldest unauthenticated connection to make room", async () => {
    const { registry, port, metrics } = await registryWith({
      maxConnections: 2,
    });
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port });
    const idle = dial(port);
    await until(() => !idle.socket.connecting);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = dial(port);
    await until(() => !second.socket.connecting);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const third = dial(port);
    await until(() => idle.closed());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.closed()).toBe(false);
    expect(third.closed()).toBe(false);
    expect(metrics).toContainEqual({
      event: "bridge.remote-adb.connection",
      port,
      state: "rejected",
      reason: "evicted",
    });
  });

  it("refuses a newcomer only when every slot is authenticated", async () => {
    const { registry, port, metrics } = await registryWith({
      maxConnections: 2,
    });
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port });
    const signedIn = [await authenticated(port), await authenticated(port)];
    const third = dial(port);
    await until(() => third.closed());
    expect(signedIn.some((client) => client.closed())).toBe(false);
    expect(registry.list()[0]?.connections).toBe(2);
    expect(metrics).toContainEqual({
      event: "bridge.remote-adb.connection",
      port,
      state: "rejected",
      reason: "connection-limit",
    });
  });

  it("close() ends the listener and every connection", async () => {
    const { registry, port } = await registryWith();
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port });
    const clients = [dial(port), dial(port)];
    await until(() => clients.every((client) => !client.socket.connecting));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(registry.close(SESSION)).resolves.toBe(2);
    await until(() => clients.every((client) => client.closed()));
    expect(registry.list()).toEqual([]);
    const late = dial(port);
    await until(() => late.closed());
    await expect(registry.close(SESSION)).resolves.toBe(0);
  });

  it("audits the connect and the disconnect of an authenticated client", async () => {
    const { platform, audits } = fakePlatform();
    const { registry, port, metrics } = await registryWith({ platform });
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port });
    const client = dial(port);
    client.socket.write(
      encodePacket(A_CNXN, 0x01000001, 1 << 20, Buffer.from("host::\0")),
    );
    await until(() => client.packets.length === 1);
    // Sign the relay's random token with the test key, as adb would.
    const privateKey = createPrivateKey(
      readFileSync(
        new URL("../../fixtures/remote-adb/test-adbkey", import.meta.url),
      ),
    );
    const signed = privateEncrypt(
      { key: privateKey, padding: cryptoConstants.RSA_PKCS1_PADDING },
      Buffer.concat([
        Buffer.from("3021300906052b0e03021a05000414", "hex"),
        client.packets[0]!.data,
      ]),
    );
    client.socket.write(encodePacket(A_AUTH, 2, 0, signed));
    await until(() =>
      client.packets.some((packet) => packet.command === A_CNXN),
    );
    expect(registry.list()[0]?.connections).toBe(1);
    expect(audits).toEqual([
      {
        controlSessionId: SESSION,
        action: "stf.control.remote-adb-connect",
        result: "succeeded",
        metadata: {
          fingerprint: "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf",
          remoteAddressHash: remoteAddressHash("127.0.0.1"),
          protocolVersion: 0x01000001,
        },
      },
    ]);
    client.socket.destroy();
    await until(() => audits.length === 2);
    expect(audits[1]).toMatchObject({
      action: "stf.control.remote-adb-disconnect",
      metadata: {
        bytesIn: 0,
        bytesOut: 0,
        services: "{}",
        reason: "client-closed",
      },
    });
    expect(metrics.map((entry) => entry.state)).toEqual([
      "authenticated",
      "closed",
    ]);
  });

  it("asks the session's workspace for an unregistered key (SR-T26)", async () => {
    let keys: string[] = [];
    const platform: RemoteAdbPlatform = {
      remoteAdbKeys: async () => ({
        userId: USER,
        keys: keys.map((publicKey) => ({ fingerprint: "x", publicKey })),
      }),
      remoteAdbAudit: async () => undefined,
    };
    const { registry, port } = await registryWith({ platform });
    const asked: Array<[string, string]> = [];
    registry.setKeyConfirmer((sessionId, request) => {
      asked.push([sessionId, request.fingerprint]);
      return true;
    });
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port });
    const client = dial(port);
    client.socket.write(
      encodePacket(A_CNXN, 0x01000001, 1 << 20, Buffer.from("host::\0")),
    );
    await until(() => client.packets.length === 1);
    const privateKey = createPrivateKey(
      readFileSync(
        new URL("../../fixtures/remote-adb/test-adbkey", import.meta.url),
      ),
    );
    client.socket.write(
      encodePacket(
        A_AUTH,
        2,
        0,
        privateEncrypt(
          { key: privateKey, padding: cryptoConstants.RSA_PKCS1_PADDING },
          Buffer.concat([
            Buffer.from("3021300906052b0e03021a05000414", "hex"),
            client.packets[0]!.data,
          ]),
        ),
      ),
    );
    await until(() => client.packets.length === 2);
    client.socket.write(
      encodePacket(A_AUTH, 3, 0, Buffer.from(`${registeredKey}\0`)),
    );
    await until(() => asked.length === 1);
    expect(asked).toEqual([
      [SESSION, "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf"],
    ]);
    keys = [registeredKey];
    await until(() =>
      client.packets.some((packet) => packet.command === A_CNXN),
    );
  });

  it("reads the banner and features from the device when an endpoint opens", async () => {
    const adb = await startFakeAdbServer((service, connection) => {
      if (service.endsWith(":features"))
        connection.reply(
          "shell_v2,cmd,delayed_ack,stat_v2,ls_v2,remount_shell",
        );
      else if (service.startsWith("host:transport:")) connection.okay();
      else if (service.startsWith("shell,v2,raw:"))
        connection.socket.end(
          Buffer.concat([
            Buffer.from("OKAY"),
            shellFrame(1, "redroid_x86_64\nredroid14_x86_64\nredroid_x86_64\n"),
            shellFrame(3, Buffer.from([0])),
          ]),
        );
    });
    fakes.push(adb);
    const min = await freePort();
    const registry = new RemoteAdbRegistry({
      runtime: {
        bind: "127.0.0.1",
        ports: { min, max: min },
        publicHost: "h",
        maxConnections: 4,
      },
      adb: { host: "127.0.0.1", port: adb.port },
      platform: fakePlatform().platform,
    });
    registries.push(registry);
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port: min });
    const client = await authenticated(min);
    const banner = client.packets
      .find((packet) => packet.command === A_CNXN)!
      .data.toString();
    expect(banner).toBe(
      "device::ro.product.name=redroid_x86_64;ro.product.model=redroid14_x86_64;ro.product.device=redroid_x86_64;features=shell_v2,cmd,stat_v2,ls_v2",
    );
  });

  it("refuses keys when the session changed hands", async () => {
    const { platform } = fakePlatform(OTHER);
    const { registry, port, metrics } = await registryWith({ platform });
    await registry.open(SESSION, { serial: SERIAL, userId: USER, port });
    const client = dial(port);
    const recorded = readFileSync(
      new URL("../../fixtures/remote-adb/connect-client.bin", import.meta.url),
    );
    const [cnxn, signature] = new PacketReader().push(recorded);
    client.socket.write(
      encodePacket(cnxn!.command, cnxn!.arg0, cnxn!.arg1, cnxn!.data),
    );
    await until(() => client.packets.length === 1);
    client.socket.write(
      encodePacket(
        signature!.command,
        signature!.arg0,
        signature!.arg1,
        signature!.data,
      ),
    );
    await until(() => client.closed());
    expect(metrics.at(-1)).toMatchObject({
      state: "rejected",
      reason: "keys-unavailable",
    });
  });
});

describe("banner and address hash", () => {
  it("builds the device banner and strips separators from values", () => {
    expect(
      deviceBanner(["redroid_x86_64", "Pixel 8;features=x", "a:b=c"]),
    ).toBe(
      "device::ro.product.name=redroid_x86_64;ro.product.model=Pixel 8featuresx;ro.product.device=abc;",
    );
  });

  it("offers the device's features cut to the allowlist, never delayed_ack (SR-T29)", () => {
    const banner = deviceBanner(
      ["redroid", "Pixel", "husky"],
      new Set([
        "delayed_ack",
        "sendrecv_v2",
        "shell_v2",
        "remount_shell",
        "cmd",
        "push_sync",
        "abb_exec",
      ]),
    );
    expect(banner).toBe(
      "device::ro.product.name=redroid;ro.product.model=Pixel;ro.product.device=husky;features=shell_v2,cmd,abb_exec,sendrecv_v2",
    );
    expect(banner).not.toContain("delayed_ack");
    expect(deviceBanner(["a", "b", "c"], new Set(["delayed_ack"]))).toBe(
      "device::ro.product.name=a;ro.product.model=b;ro.product.device=c;",
    );
  });

  it("hashes the remote address to 16 hex characters", () => {
    expect(remoteAddressHash("192.0.2.1")).toMatch(/^[0-9a-f]{16}$/);
    expect(remoteAddressHash("192.0.2.1")).not.toBe(
      remoteAddressHash("192.0.2.2"),
    );
  });
});
