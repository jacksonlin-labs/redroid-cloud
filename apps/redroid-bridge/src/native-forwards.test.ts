import { createServer, type Server } from "node:net";

import { afterEach, describe, expect, it } from "vitest";
import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import type { AuditMetadata, DeviceChannel } from "./device-backend.js";
import {
  clearReverseForwards,
  NativeForwards,
  probeLocalPort,
} from "./native-forwards.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

const grant = { serial: "127.0.0.1:56000" } as Phase4TicketGrant;
let server: FakeAdbServer | null = null;
let listener: Server | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
  await new Promise<void>((resolve) =>
    listener ? listener.close(() => resolve()) : resolve(),
  );
  listener = null;
});

/** A real local listener standing in for the forward target. */
const listen = async () => {
  listener = createServer((socket) => socket.end());
  await new Promise<void>((resolve) =>
    listener?.listen(0, "127.0.0.1", resolve),
  );
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
};

/** reverse services answered as recorded (OKAY + handler status). */
const setup = async (reply: (service: string) => string = () => "OKAYOKAY") => {
  const services: string[] = [];
  server = await startFakeAdbServer((service, connection) => {
    if (service.startsWith("host:transport:")) {
      connection.okay();
      return;
    }
    services.push(service);
    if (service === "host:devices-l")
      connection.reply(
        "127.0.0.1:56000 device transport_id:1\n127.0.0.1:56001 offline transport_id:2\nemulator-5554 device transport_id:3\n127.0.0.1:56004 device transport_id:4\n",
      );
    else connection.socket.end(reply(service));
  });
  const events: Array<{ type: string; payload: { items: unknown[] } }> = [];
  const audits: Array<{ action: string; metadata?: AuditMetadata }> = [];
  const channel = {
    grant,
    emit: (type: string, payload: { items: unknown[] }) =>
      events.push({ type, payload }),
    audit: async (action: string, metadata?: AuditMetadata) => {
      audits.push({ action, ...(metadata ? { metadata } : {}) });
    },
  } as unknown as DeviceChannel;
  const adb = { host: "127.0.0.1", port: server.port };
  return {
    forwards: new NativeForwards(channel, adb),
    adb,
    services,
    events,
    audits,
  };
};

describe("NativeForwards", () => {
  it("probes the target, creates the reverse forward and lists it", async () => {
    const target = await listen();
    const { forwards, services, events, audits } = await setup();
    const { id } = await forwards.create({
      host: "127.0.0.1",
      targetPort: target,
      devicePort: 39001,
    });
    expect(services).toEqual([
      `reverse:forward:norebind:tcp:39001;tcp:${target}`,
    ]);
    expect(events.at(-1)?.payload.items).toEqual([
      { id, host: "127.0.0.1", port: 39001 },
    ]);
    expect(audits).toEqual([
      {
        action: "stf.control.port-forward-create",
        metadata: { devicePort: 39001, targetPort: target },
      },
    ]);
    await forwards.remove({ id: String(id) });
    expect(services.at(-1)).toBe("reverse:killforward:tcp:39001");
    expect(events.at(-1)?.payload.items).toEqual([]);
  });

  it("refuses a target with nothing listening, without touching the device", async () => {
    const closed = await listen();
    await new Promise<void>((resolve) => listener?.close(() => resolve()));
    listener = null;
    const { forwards, services } = await setup();
    await expect(
      forwards.create({
        host: "localhost",
        targetPort: closed,
        devicePort: 39002,
      }),
    ).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      reason: "目标端口没有服务在监听",
    });
    expect(services).toEqual([]);
  });

  it("reports a device port another forward already holds", async () => {
    const target = await listen();
    const { forwards } = await setup(
      () => "OKAYFAIL001dcannot rebind existing socket",
    );
    await expect(
      forwards.create({
        host: "127.0.0.1",
        targetPort: target,
        devicePort: 39003,
      }),
    ).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      message: "cannot rebind existing socket",
    });
  });

  it("allows ten forwards per channel", async () => {
    const target = await listen();
    const { forwards } = await setup();
    for (let index = 0; index < 10; index += 1)
      await forwards.create({
        host: "127.0.0.1",
        targetPort: target,
        devicePort: 39100 + index,
      });
    await expect(
      forwards.create({
        host: "127.0.0.1",
        targetPort: target,
        devicePort: 39200,
      }),
    ).rejects.toMatchObject({ code: "BACKPRESSURE_LIMIT" });
  });

  it("removes every forward of the channel when it closes", async () => {
    const target = await listen();
    const { forwards, services } = await setup();
    await forwards.create({
      host: "127.0.0.1",
      targetPort: target,
      devicePort: 39301,
    });
    await forwards.create({
      host: "127.0.0.1",
      targetPort: target,
      devicePort: 39302,
    });
    await forwards.closeAll();
    expect(
      services
        .filter((service) => service.startsWith("reverse:killforward:"))
        .sort(),
    ).toEqual([
      "reverse:killforward:tcp:39301",
      "reverse:killforward:tcp:39302",
    ]);
  });
});

describe("startup cleanup", () => {
  it("clears reverse forwards on every online loopback device and skips the rest", async () => {
    const { adb, services } = await setup();
    await expect(clearReverseForwards(adb)).resolves.toEqual({
      cleared: 2,
      failed: 0,
    });
    expect(services).toEqual([
      "host:devices-l",
      "reverse:killforward-all",
      "reverse:killforward-all",
    ]);
  });

  it("probeLocalPort sees an open and a closed port", async () => {
    const port = await listen();
    await expect(probeLocalPort(port)).resolves.toBe(true);
    await new Promise<void>((resolve) => listener?.close(() => resolve()));
    listener = null;
    await expect(probeLocalPort(port)).resolves.toBe(false);
  });
});
