import { readFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import {
  startFakeAdbServer,
  until,
  type FakeAdbConnection,
  type FakeAdbServer,
} from "../testing/fake-adb-server.js";
import {
  isDeniedService,
  RelayConnection,
  serviceCategory,
  type KeyConfirmationRequest,
  type RelayConnectionOptions,
  type RelayConnectionSummary,
} from "./connection.js";
import {
  A_AUTH,
  A_CLSE,
  A_CNXN,
  A_OKAY,
  A_OPEN,
  A_WRTE,
  AUTH_TOKEN,
  DENIED_SERVICE_PREFIXES,
  MAX_DATA,
  MAX_STREAMS_PER_CONNECTION,
} from "./constants.js";
import { encodePacket, PacketReader, type AdbPacket } from "./packet.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/remote-adb/${name}`, import.meta.url));
const recorded = new PacketReader().push(fixture("connect-client.bin"));
const [cnxn, signature, publicKey] = recorded as [
  AdbPacket,
  AdbPacket,
  AdbPacket,
];
const token = fixture("token.bin");
const registeredKey = fixture("test-adbkey.pub").toString("utf8").trim();
const SERIAL = "127.0.0.1:5555";
const BANNER =
  "device::ro.product.name=redroid;ro.product.model=Pixel;ro.product.device=redroid;";

const raw = (packet: AdbPacket) =>
  encodePacket(packet.command, packet.arg0, packet.arg1, packet.data);

/** The user's side: a socket plus every packet the relay sent it. */
class Client {
  readonly packets: AdbPacket[] = [];
  closed = false;
  private readonly reader = new PacketReader();
  constructor(readonly socket: Socket) {
    socket.on("data", (chunk: Buffer) =>
      this.packets.push(...this.reader.push(chunk)),
    );
    socket.on("close", () => {
      this.closed = true;
    });
    socket.on("error", () => undefined);
  }
  send(command: number, arg0: number, arg1: number, data?: Buffer) {
    this.socket.write(encodePacket(command, arg0, arg1, data));
  }
  of(command: number) {
    return this.packets.filter((packet) => packet.command === command);
  }
  /**
   * Replays the recorded CNXN (or `hello`) and AUTH(SIGNATURE), then waits
   * for the answer: CNXN, a second AUTH(TOKEN), or the close.
   */
  async signIn(hello: Buffer = raw(cnxn)) {
    this.socket.write(hello);
    await until(() => this.of(A_AUTH).length === 1);
    this.socket.write(raw(signature));
    await until(
      () =>
        this.of(A_CNXN).length === 1 ||
        this.of(A_AUTH).length === 2 ||
        this.closed,
    );
  }
}

const servers: Server[] = [];
const fakes: FakeAdbServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.close();
  for (const fake of fakes.splice(0)) await fake.close();
});

/** A device whose every service echoes what it receives, upper-cased. */
const echoDevice = async (
  onService?: (service: string, connection: FakeAdbConnection) => boolean,
) => {
  const fake = await startFakeAdbServer((service, connection) => {
    if (service.startsWith("host:transport:")) {
      connection.okay();
      return;
    }
    if (onService?.(service, connection)) return;
    connection.okay();
    connection.raw((chunk) =>
      connection.socket.write(chunk.toString("latin1").toUpperCase()),
    );
  });
  fakes.push(fake);
  return fake;
};

const relay = async (
  overrides: Partial<RelayConnectionOptions> & { adbPort: number },
) => {
  const summaries: RelayConnectionSummary[] = [];
  const accepted: Array<{ fingerprint: string; protocolVersion: number }> = [];
  let connection: RelayConnection | null = null;
  const server = createServer((socket) => {
    connection = new RelayConnection({
      socket,
      adb: { host: "127.0.0.1", port: overrides.adbPort },
      serial: SERIAL,
      banner: BANNER,
      registeredKeys: async () => [registeredKey],
      onAuthenticated: async (info) => {
        accepted.push(info);
      },
      onClosed: (summary) => summaries.push(summary),
      token,
      ...overrides,
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const client = new Client(connect(address.port, "127.0.0.1"));
  await until(() => connection !== null);
  return { client, summaries, accepted, connection: () => connection! };
};

describe("RelayConnection handshake (recorded adb connect)", () => {
  it("accepts a registered key's signature and sends the device banner", async () => {
    const adb = await echoDevice();
    const { client, accepted, connection } = await relay({ adbPort: adb.port });
    await client.signIn();
    const [reply] = client.of(A_CNXN);
    expect(reply).toMatchObject({ arg0: 0x01000001, arg1: MAX_DATA });
    expect(reply!.data.toString()).toBe(BANNER);
    expect(accepted).toEqual([
      {
        fingerprint: "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf",
        protocolVersion: 0x01000001,
      },
    ]);
    expect(connection().authenticated).toBe(true);
    // AUTH(TOKEN) carries the connection's token.
    expect(client.of(A_AUTH)[0]).toMatchObject({
      arg0: AUTH_TOKEN,
      data: token,
    });
  });

  it("asks again after an unknown signature, then refuses an unregistered key", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => [],
    });
    await client.signIn();
    expect(client.of(A_AUTH)).toHaveLength(2);
    client.socket.write(raw(publicKey));
    await until(() => client.closed);
    expect(client.of(A_CNXN)).toEqual([]);
    expect(summaries).toMatchObject([
      { authenticated: false, reason: "key-not-registered" },
    ]);
  });

  it("accepts a presented key registered after the connect (read again)", async () => {
    const adb = await echoDevice();
    let reads = 0;
    const { client } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => (reads++ === 0 ? [] : [registeredKey]),
    });
    await client.signIn();
    client.socket.write(raw(publicKey));
    await until(() => client.of(A_CNXN).length === 1);
    expect(reads).toBe(2);
  });

  it("refuses a public key that did not make the last signature", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => [],
    });
    client.socket.write(raw(cnxn));
    await until(() => client.of(A_AUTH).length === 1);
    const forged = Buffer.from(signature.data);
    forged[0] = forged[0]! ^ 1;
    client.send(A_AUTH, 2, 0, forged);
    await until(() => client.of(A_AUTH).length === 2);
    client.socket.write(raw(publicKey));
    await until(() => client.closed);
    expect(summaries[0]?.reason).toBe("signature-mismatch");
  });

  it("refuses a public key without any signature first", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({ adbPort: adb.port });
    client.socket.write(raw(cnxn));
    await until(() => client.of(A_AUTH).length === 1);
    client.socket.write(raw(publicKey));
    await until(() => client.closed);
    expect(summaries[0]?.reason).toBe("signature-mismatch");
  });

  it("refuses the connection when the connect audit fails", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      onAuthenticated: () => Promise.reject(new Error("platform down")),
    });
    await client.signIn();
    expect(client.closed).toBe(true);
    expect(client.of(A_CNXN)).toEqual([]);
    expect(summaries[0]).toMatchObject({
      authenticated: false,
      reason: "audit-failed",
    });
  });

  it("closes, without an unhandled rejection, when keys cannot be read", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: () => Promise.reject(new Error("platform down")),
    });
    await client.signIn();
    expect(summaries[0]?.reason).toBe("keys-unavailable");
  });

  it("does not leak a rejected key read when the client leaves before signing", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: () => Promise.reject(new Error("platform down")),
    });
    client.socket.write(raw(cnxn));
    await until(() => client.of(A_AUTH).length === 1);
    client.socket.destroy();
    await until(() => summaries.length === 1);
    expect(summaries[0]?.reason).toBe("client-closed");
  });

  it("closes on a flood of packets behind a pending key read", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: () => new Promise<readonly string[]>(() => undefined),
    });
    client.socket.write(raw(cnxn));
    await until(() => client.of(A_AUTH).length === 1);
    for (let index = 0; index < 20; index += 1)
      client.socket.write(raw(signature));
    await until(() => client.closed);
    expect(summaries[0]?.reason).toBe("auth-flood");
  });

  it("closes a connection that has not authenticated by the deadline", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      authDeadlineMs: 50,
    });
    client.socket.write(raw(cnxn));
    await until(() => client.closed);
    expect(summaries[0]?.reason).toBe("auth-timeout");
  });

  it.each([
    [
      "an OPEN before authentication",
      () => encodePacket(A_OPEN, 1, 0, Buffer.from("shell:id\0")),
    ],
    [
      "a bad magic",
      () => {
        const bytes = raw(cnxn);
        bytes.writeUInt32LE(0, 20);
        return bytes;
      },
    ],
    [
      "a CNXN below the minimum version",
      () => encodePacket(A_CNXN, 0x00ffffff, MAX_DATA, Buffer.from("host::\0")),
    ],
  ])("closes on %s", async (_name, bytes) => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({ adbPort: adb.port });
    client.socket.write(bytes());
    await until(() => client.closed);
    expect(summaries[0]?.authenticated).toBe(false);
    expect(adb.connections).toHaveLength(0);
  });
});

describe("RelayConnection streams", () => {
  const online = async (adbPort: number) => {
    const context = await relay({ adbPort });
    await context.client.signIn();
    return context;
  };

  it("relays a service both ways and counts bytes and categories", async () => {
    const adb = await echoDevice();
    const { client, connection, summaries } = await online(adb.port);
    client.send(A_OPEN, 7, 0, Buffer.from("shell:cat\0"));
    await until(() => client.of(A_OKAY).length === 1);
    const [ready] = client.of(A_OKAY);
    expect(ready!.arg1).toBe(7);
    const localId = ready!.arg0;
    client.send(A_WRTE, 7, localId, Buffer.from("hello"));
    await until(() => client.of(A_WRTE).length === 1);
    expect(client.of(A_WRTE)[0]).toMatchObject({ arg0: localId, arg1: 7 });
    expect(client.of(A_WRTE)[0]!.data.toString()).toBe("HELLO");
    // OKAY for our WRTE upstream: the second OKAY on the stream.
    expect(client.of(A_OKAY)).toHaveLength(2);
    expect(adb.connections.at(-1)?.services).toEqual([
      `host:transport:${SERIAL}`,
      "shell:cat",
    ]);
    connection().close("test");
    await until(() => summaries.length === 1);
    expect(summaries[0]).toMatchObject({
      authenticated: true,
      bytesIn: 5,
      bytesOut: 5,
      services: { shell: 1 },
      reason: "test",
    });
  });

  it.each(DENIED_SERVICE_PREFIXES.map((prefix) => [prefix]))(
    "refuses %s without dialling the device",
    async (prefix) => {
      const adb = await echoDevice();
      const { client } = await online(adb.port);
      client.send(A_OPEN, 3, 0, Buffer.from(`${prefix}x\0`));
      await until(() => client.of(A_CLSE).length === 1);
      expect(client.of(A_CLSE)[0]).toMatchObject({ arg0: 0, arg1: 3 });
      expect(adb.connections).toHaveLength(0);
    },
  );

  it.each([
    ["host:transport:127.0.0.1:56001"],
    ["host:kill"],
    ["host:connect:192.0.2.1:22"],
    ["host:disconnect:127.0.0.1:56000"],
    ["host-serial:127.0.0.1:56001:forward:tcp:1;tcp:1"],
    ["host-transport-id:1:shell:id"],
    ["host-usb:shell:id"],
    ["host-local:shell:id"],
    ["host"],
  ])("refuses the adb server's own request %s", async (service) => {
    const adb = await echoDevice();
    const { client } = await online(adb.port);
    client.send(A_OPEN, 3, 0, Buffer.from(`${service}\0`));
    await until(() => client.of(A_CLSE).length === 1);
    expect(client.of(A_CLSE)[0]).toMatchObject({ arg0: 0, arg1: 3 });
    expect(adb.connections).toHaveLength(0);
  });

  it("keeps the NULs inside a service name: abb_exec arguments (SR-T29-fix-1)", async () => {
    const adb = await echoDevice();
    const { client } = await online(adb.port);
    client.send(
      A_OPEN,
      8,
      0,
      Buffer.from("abb_exec:package\x00install\x00-r\x00-S\x008538\x00"),
    );
    await until(() => client.of(A_OKAY).length === 1);
    expect(adb.connections.at(-1)?.services).toEqual([
      `host:transport:${SERIAL}`,
      "abb_exec:package\x00install\x00-r\x00-S\x008538",
    ]);
  });

  it("checks the deny list against the whole name, NULs included", async () => {
    const adb = await echoDevice();
    const { client } = await online(adb.port);
    client.send(A_OPEN, 9, 0, Buffer.from("reverse:forward\x00tcp:1\x00"));
    await until(() => client.of(A_CLSE).length === 1);
    expect(adb.connections).toHaveLength(0);
  });

  it("refuses a service the device refuses", async () => {
    const adb = await echoDevice((service, connection) => {
      connection.fail("closed");
      return true;
    });
    const { client } = await online(adb.port);
    client.send(A_OPEN, 4, 0, Buffer.from("nosuch:\0"));
    await until(() => client.of(A_CLSE).length === 1);
    expect(client.of(A_CLSE)[0]).toMatchObject({ arg0: 0, arg1: 4 });
  });

  it("keeps one WRTE in flight per stream until the client's OKAY", async () => {
    const big = Buffer.alloc(MAX_DATA * 2 + 10, 0x61);
    const adb = await echoDevice((service, connection) => {
      if (service !== "exec:big") return false;
      connection.okay();
      connection.socket.write(big);
      connection.socket.end();
      return true;
    });
    const { client } = await online(adb.port);
    client.send(A_OPEN, 9, 0, Buffer.from("exec:big\0"));
    await until(() => client.of(A_OKAY).length === 1);
    const localId = client.of(A_OKAY)[0]!.arg0;
    let received = 0;
    for (let count = 1; received < big.length; count += 1) {
      await until(() => client.of(A_WRTE).length === count);
      // Nothing more until this one is acknowledged.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(client.of(A_WRTE)).toHaveLength(count);
      const piece = client.of(A_WRTE).at(-1)!;
      expect(piece).toMatchObject({ arg0: localId, arg1: 9 });
      expect(piece.data.length).toBeLessThanOrEqual(MAX_DATA);
      received += piece.data.length;
      // The device ended: CLSE only after the last WRTE is acknowledged.
      expect(client.of(A_CLSE)).toHaveLength(0);
      client.send(A_OKAY, 9, localId);
    }
    expect(received).toBe(big.length);
    await until(() => client.of(A_CLSE).length === 1);
    expect(client.of(A_CLSE)[0]).toMatchObject({ arg0: localId, arg1: 9 });
  });

  it("splits device output at the negotiated maxdata", async () => {
    const adb = await echoDevice((service, connection) => {
      if (service !== "exec:out") return false;
      connection.okay();
      connection.socket.write(Buffer.alloc(10_000, 0x63));
      return true;
    });
    const { client } = await relay({ adbPort: adb.port });
    await client.signIn(
      encodePacket(A_CNXN, 0x01000001, 4096, Buffer.from("host::\0")),
    );
    expect(client.of(A_CNXN)[0]).toMatchObject({ arg1: 4096 });
    client.send(A_OPEN, 2, 0, Buffer.from("exec:out\0"));
    await until(() => client.of(A_OKAY).length === 1);
    const localId = client.of(A_OKAY)[0]!.arg0;
    let received = 0;
    for (let count = 1; received < 10_000; count += 1) {
      await until(() => client.of(A_WRTE).length === count);
      const piece = client.of(A_WRTE).at(-1)!;
      expect(piece.data.length).toBeLessThanOrEqual(4096);
      received += piece.data.length;
      client.send(A_OKAY, 2, localId);
    }
    expect(client.of(A_WRTE).length).toBeGreaterThanOrEqual(3);
  });

  it("holds the OKAY for a WRTE until the device side drains", async () => {
    let device: Socket | null = null;
    const adb = await echoDevice((service, connection) => {
      if (service !== "exec:sink") return false;
      connection.okay();
      device = connection.socket;
      connection.raw(() => undefined);
      connection.socket.pause();
      return true;
    });
    const { client } = await online(adb.port);
    client.send(A_OPEN, 5, 0, Buffer.from("exec:sink\0"));
    await until(() => client.of(A_OKAY).length === 1 && device !== null);
    const localId = client.of(A_OKAY)[0]!.arg0;
    const chunk = Buffer.alloc(MAX_DATA, 0x62);
    // Write until an OKAY does not come back: the device is not reading.
    let acknowledged = 1;
    for (let round = 0; round < 400; round += 1) {
      client.send(A_WRTE, 5, localId, chunk);
      const before = Date.now();
      while (
        client.of(A_OKAY).length === acknowledged &&
        Date.now() - before < 100
      )
        await new Promise((resolve) => setTimeout(resolve, 2));
      if (client.of(A_OKAY).length === acknowledged) break;
      acknowledged = client.of(A_OKAY).length;
    }
    const held = client.of(A_OKAY).length;
    expect(held).toBe(acknowledged);
    expect(held).toBeLessThan(401);
    device!.resume();
    await until(() => client.of(A_OKAY).length === held + 1, 5_000);
  });

  it("refuses the stream past the per-connection limit", async () => {
    const adb = await echoDevice();
    const { client } = await online(adb.port);
    // Open in batches: 256 simultaneous connects to the fake device overflow
    // macOS's listen backlog (somaxconn 128), which is not the limit under test.
    for (let id = 1; id <= MAX_STREAMS_PER_CONNECTION; id += 1) {
      client.send(A_OPEN, id, 0, Buffer.from("shell:cat\0"));
      if (id % 64 === 0)
        await until(() => client.of(A_OKAY).length === id, 10_000);
    }
    client.send(
      A_OPEN,
      MAX_STREAMS_PER_CONNECTION + 1,
      0,
      Buffer.from("shell:cat\0"),
    );
    await until(
      () =>
        client.of(A_OKAY).length + client.of(A_CLSE).length ===
        MAX_STREAMS_PER_CONNECTION + 1,
      10_000,
    );
    expect(client.of(A_OKAY)).toHaveLength(MAX_STREAMS_PER_CONNECTION);
    expect(client.of(A_CLSE)).toEqual([
      expect.objectContaining({
        arg0: 0,
        arg1: MAX_STREAMS_PER_CONNECTION + 1,
      }),
    ]);
  });

  it("closes the device side when the client closes a stream", async () => {
    const adb = await echoDevice();
    const { client } = await online(adb.port);
    client.send(A_OPEN, 6, 0, Buffer.from("shell:cat\0"));
    await until(() => client.of(A_OKAY).length === 1);
    client.send(A_CLSE, 6, client.of(A_OKAY)[0]!.arg0);
    await until(() => adb.closed() === 1);
  });

  it("closes every device stream when the connection closes", async () => {
    const adb = await echoDevice();
    const { client, connection } = await online(adb.port);
    for (const id of [1, 2, 3])
      client.send(A_OPEN, id, 0, Buffer.from("shell:cat\0"));
    await until(() => client.of(A_OKAY).length === 3);
    connection().close("endpoint-closed");
    await until(() => adb.closed() === 3 && client.closed);
  });
});

describe("service classification", () => {
  it("files services by prefix, with other as the rest", () => {
    expect(serviceCategory("shell,v2,raw:ls")).toBe("shell");
    expect(serviceCategory("sync:")).toBe("sync");
    expect(serviceCategory("abb_exec:package\0list")).toBe("abb");
    expect(serviceCategory("localabstract:scrcpy")).toBe("localabstract");
    expect(serviceCategory("reboot:")).toBe("other");
    expect(isDeniedService("hostname:")).toBe(false);
  });

  it("denies the prefixes and nothing that merely contains them", () => {
    expect(isDeniedService("reverse:forward:tcp:1;tcp:1")).toBe(true);
    expect(isDeniedService("reconnect")).toBe(true);
    expect(isDeniedService("shell:echo reverse:")).toBe(false);
  });
});

describe("RelayConnection key confirmation (SR-T26)", () => {
  const publicKeyBase64 = registeredKey.split(" ")[0]!;

  it("asks the workspace, then accepts once the key is registered", async () => {
    const adb = await echoDevice();
    const asked: KeyConfirmationRequest[] = [];
    let registered = false;
    const { client, accepted } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => (registered ? [registeredKey] : []),
      confirmKey: (request) => {
        asked.push(request);
        return true;
      },
      confirmPollMs: 10,
      confirmWaitMs: 2_000,
    });
    await client.signIn();
    client.socket.write(raw(publicKey));
    await until(() => asked.length === 1);
    expect(asked[0]).toEqual({
      fingerprint: "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf",
      title: "sr-t24-test-only@fixture",
      publicKey: publicKeyBase64,
      remoteAddress: "127.0.0.1",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.of(A_CNXN)).toEqual([]);
    registered = true;
    await until(() => client.of(A_CNXN).length === 1);
    expect(accepted).toHaveLength(1);
  });

  it("refuses at once when there is no workspace to ask", async () => {
    const adb = await echoDevice();
    let reads = 0;
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => {
        reads += 1;
        return [];
      },
      confirmKey: () => false,
      confirmPollMs: 10,
    });
    await client.signIn();
    client.socket.write(raw(publicKey));
    await until(() => client.closed);
    expect(summaries[0]?.reason).toBe("key-not-registered");
    // The signature read and the public-key read, nothing more.
    expect(reads).toBe(2);
  });

  it("gives up when the key is not registered in time", async () => {
    const adb = await echoDevice();
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => [],
      confirmKey: () => true,
      confirmPollMs: 10,
      confirmWaitMs: 100,
    });
    await client.signIn();
    client.socket.write(raw(publicKey));
    await until(() => client.closed);
    expect(summaries[0]?.reason).toBe("key-not-confirmed");
    expect(client.of(A_CNXN)).toEqual([]);
  });

  it("stops polling when the client leaves while waiting", async () => {
    const adb = await echoDevice();
    let reads = 0;
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => {
        reads += 1;
        return [];
      },
      confirmKey: () => true,
      confirmPollMs: 20,
      confirmWaitMs: 5_000,
    });
    await client.signIn();
    client.socket.write(raw(publicKey));
    await until(() => reads >= 3);
    client.socket.destroy();
    await until(() => summaries.length === 1);
    const after = reads;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reads).toBeLessThanOrEqual(after + 1);
    expect(summaries[0]?.reason).toBe("client-closed");
  });

  it("closes when the keys cannot be read while waiting", async () => {
    const adb = await echoDevice();
    let reads = 0;
    const { client, summaries } = await relay({
      adbPort: adb.port,
      registeredKeys: async () => {
        reads += 1;
        if (reads > 2) throw new Error("session released");
        return [];
      },
      confirmKey: () => true,
      confirmPollMs: 10,
      confirmWaitMs: 2_000,
    });
    await client.signIn();
    client.socket.write(raw(publicKey));
    await until(() => client.closed);
    expect(summaries[0]?.reason).toBe("keys-unavailable");
  });
});
