import { afterEach, describe, expect, it } from "vitest";
import {
  bridgeHealthSchema,
  bridgeCapabilitiesSchema,
} from "@redroid/redroid-contract";

import { BridgeStatus } from "./bridge-status.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

const at = (iso: string) => () => new Date(iso);

describe("capabilities (03 §3.1)", () => {
  const status = new BridgeStatus({
    adb: { host: "127.0.0.1", port: 1 },
    now: at("2026-10-04T00:00:00.000Z"),
  });

  it("reports every group native under the platform lease, with the relay's ports", () => {
    const capabilities = bridgeCapabilitiesSchema.parse(
      status.capabilities(true, { min: 7400, max: 7499 }),
    );
    expect(capabilities.dataPlane).toBe("redroid-control-v1");
    expect(capabilities.deviceBackend).toEqual({
      commands: "native",
      screen: "native",
      remoteAdb: "native",
      lease: "platform",
      remoteAdbPorts: { min: 7400, max: 7499 },
    });
  });

  it("names no STF identity or STF lease capability (SR-T38, 03 §10)", () => {
    expect(Object.keys(status.capabilities(true, null)).sort()).toEqual([
      "adbPublicKeyAdd",
      "adbPublicKeyListDelete",
      "contractVersion",
      "dataPlane",
      "deviceBackend",
      "devices",
      "groups",
      "observedAt",
    ]);
    for (const retired of [
      "identities",
      "accessTokens",
      "controlAcquireRelease",
    ])
      expect(
        bridgeCapabilitiesSchema.safeParse({
          ...status.capabilities(true, null),
          [retired]: "supported",
        }).success,
      ).toBe(false);
  });

  it("reports no ports without a relay, and no data plane without phase 4", () => {
    const capabilities = bridgeCapabilitiesSchema.parse(
      status.capabilities(false, null),
    );
    expect(capabilities.dataPlane).toBe("phase4-disabled");
    expect(capabilities.deviceBackend?.remoteAdbPorts).toBeNull();
  });
});

describe("health", () => {
  it("is healthy while the adb server answers host:version", async () => {
    const asked: string[] = [];
    server = await startFakeAdbServer((service, connection) => {
      asked.push(service);
      if (service === "host:version") connection.reply("0029");
    });
    const status = new BridgeStatus({
      adb: { host: "127.0.0.1", port: server.port },
      now: at("2026-10-04T00:00:00.000Z"),
    });
    const health = bridgeHealthSchema.parse(await status.health());
    expect(asked).toEqual(["host:version"]);
    expect(health).toEqual({
      status: "healthy",
      stfVersion: "3.7.9",
      circuit: "closed",
      consecutiveFailures: 0,
      lastSuccessAt: "2026-10-04T00:00:00.000Z",
      checkedAt: "2026-10-04T00:00:00.000Z",
    });
  });

  it("reports unavailable, counting failures, while the adb server is down", async () => {
    let up = true;
    const status = new BridgeStatus({
      adb: { host: "127.0.0.1", port: 1 },
      now: at("2026-10-04T00:00:00.000Z"),
      probe: async () => {
        if (!up) throw new Error("connect ECONNREFUSED");
      },
    });
    await status.health();
    up = false;
    await status.health();
    const health = bridgeHealthSchema.parse(await status.health());
    expect(health).toMatchObject({
      status: "unavailable",
      circuit: "open",
      consecutiveFailures: 2,
      lastSuccessAt: "2026-10-04T00:00:00.000Z",
    });
    up = true;
    await expect(status.health()).resolves.toMatchObject({
      status: "healthy",
      consecutiveFailures: 0,
    });
  });

  it("says unavailable, not an error, when nothing listens on the adb port", async () => {
    server = await startFakeAdbServer(() => undefined);
    const port = server.port;
    await server.close();
    server = null;
    const status = new BridgeStatus({ adb: { host: "127.0.0.1", port } });
    await expect(status.health()).resolves.toMatchObject({
      status: "unavailable",
      lastSuccessAt: null,
    });
  });
});
