import { afterEach, describe, expect, it } from "vitest";

import { DeviceInventory } from "./device-inventory.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

/** An adb server whose `host:devices-l` answers whatever `listing()` says. */
const adbListing = async (listing: () => string) => {
  server = await startFakeAdbServer((service, connection) => {
    if (service === "host:devices-l") connection.reply(listing());
  });
  return { host: "127.0.0.1", port: server.port };
};

const line = (serial: string, state: string) =>
  `${serial}  ${state} product:redroid model:redroid device:redroid transport_id:1\n`;

describe("DeviceInventory (03 §3.2)", () => {
  it("reports present and ready from 5038, never using or an owner", async () => {
    const adb = await adbListing(
      () =>
        line("127.0.0.1:56000", "device") +
        line("127.0.0.1:56001", "offline") +
        line("127.0.0.1:56002", "device"),
    );
    const inventory = new DeviceInventory({
      adb,
      readReady: async (serial) => serial !== "127.0.0.1:56002",
    });
    const devices = await inventory.list();
    expect(
      devices.map(({ serial, present, ready }) => ({ serial, present, ready })),
    ).toEqual([
      { serial: "127.0.0.1:56000", present: true, ready: true },
      { serial: "127.0.0.1:56001", present: false, ready: false },
      { serial: "127.0.0.1:56002", present: true, ready: false },
    ]);
    expect(devices[0]).toMatchObject({
      using: false,
      ownerRef: null,
      remoteConnect: false,
      remoteConnectEndpoint: null,
      freshness: "fresh",
    });
  });

  it("caches for 5 s and reads boot state again only when needed", async () => {
    let lists = 0;
    let now = 1_000_000;
    const adb = await adbListing(() => {
      lists += 1;
      return (
        line("127.0.0.1:56000", "device") + line("127.0.0.1:56003", "device")
      );
    });
    const reads: string[] = [];
    let booted = false;
    const inventory = new DeviceInventory({
      adb,
      now: () => now,
      readReady: async (serial) => {
        reads.push(serial);
        return serial === "127.0.0.1:56000" || booted;
      },
    });
    await inventory.list();
    await inventory.list();
    expect(lists).toBe(1);
    now += 5_000;
    booted = true;
    const later = await inventory.list();
    expect(lists).toBe(2);
    // 56000 said ready and is not read again within 60 s; 56003 was booting.
    expect(reads).toEqual([
      "127.0.0.1:56000",
      "127.0.0.1:56003",
      "127.0.0.1:56003",
    ]);
    expect(
      later.find((device) => device.serial === "127.0.0.1:56003")?.ready,
    ).toBe(true);
    now += 60_000;
    await inventory.list();
    expect(reads.filter((serial) => serial === "127.0.0.1:56000")).toHaveLength(
      2,
    );
  });

  it("keeps the last snapshot, as stale, when the adb server stops answering", async () => {
    let now = 1_000_000;
    let answer = true;
    server = await startFakeAdbServer((service, connection) => {
      if (service !== "host:devices-l") return;
      if (answer) connection.reply(line("127.0.0.1:56000", "device"));
      else connection.fail("adb server is gone");
    });
    const inventory = new DeviceInventory({
      adb: { host: "127.0.0.1", port: server.port },
      now: () => now,
      readReady: async () => true,
    });
    await inventory.list();
    answer = false;
    now += 11_000;
    const devices = await inventory.list();
    expect(devices[0]).toMatchObject({ present: true, freshness: "stale" });
  });

  it("answers an unlisted serial as not present, and splits a batch", async () => {
    const adb = await adbListing(() => line("127.0.0.1:56000", "device"));
    const inventory = new DeviceInventory({ adb, readReady: async () => true });
    await expect(inventory.get("127.0.0.1:59999")).resolves.toMatchObject({
      serial: "127.0.0.1:59999",
      present: false,
      ready: false,
    });
    await expect(
      inventory.batch(["127.0.0.1:56000", "127.0.0.1:59999"]),
    ).resolves.toMatchObject({
      devices: [{ serial: "127.0.0.1:56000", present: true }],
      missingSerials: ["127.0.0.1:59999"],
    });
  });

  it("counts a getprop failure as not ready", async () => {
    const adb = await adbListing(() => line("127.0.0.1:56000", "device"));
    const inventory = new DeviceInventory({
      adb,
      readReady: () => Promise.reject(new Error("closed")),
    });
    await expect(inventory.get("127.0.0.1:56000")).resolves.toMatchObject({
      present: true,
      ready: false,
    });
  });
});
