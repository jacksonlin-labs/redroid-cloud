import { afterEach, describe, expect, it } from "vitest";

import {
  adbHostQuery,
  deviceFeatures,
  listDevices,
  openAdbService,
  parseDevicesLong,
  readHostReply,
} from "./adb-host.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});
const at = (fake: FakeAdbServer) => ({ host: "127.0.0.1", port: fake.port });

// Constructed from the `host:devices-l` layout recorded on LAN (SR-T4 adds
// the recorded bytes themselves).
const DEVICES_L = [
  "127.0.0.1:56000        device product:redroid_x86_64 model:redroid13_x86_64 device:redroid_x86_64 transport_id:17",
  "127.0.0.1:56001        offline transport_id:14",
  "127.0.0.1:56002        unauthorized transport_id:20",
  "emulator-5554          no permissions (missing udev rules?); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:3",
  "",
].join("\n");

describe("parseDevicesLong (构造)", () => {
  it("reads serial, state and key:value properties per line", () => {
    const entries = parseDevicesLong(DEVICES_L);
    expect(entries.map(({ serial, state }) => [serial, state])).toEqual([
      ["127.0.0.1:56000", "device"],
      ["127.0.0.1:56001", "offline"],
      ["127.0.0.1:56002", "unauthorized"],
      ["emulator-5554", "no permissions"],
    ]);
    expect(entries[0]?.properties).toEqual({
      product: "redroid_x86_64",
      model: "redroid13_x86_64",
      device: "redroid_x86_64",
      transport_id: "17",
    });
    expect(entries[1]?.properties).toEqual({ transport_id: "14" });
  });

  it("maps a state it does not know to unknown and skips blank lines", () => {
    expect(parseDevicesLong("\n\nserial-x   host\r\n")).toEqual([
      { serial: "serial-x", state: "unknown", properties: {} },
    ]);
  });
});

describe("readHostReply (构造)", () => {
  it("waits for the whole length-prefixed payload", () => {
    const full = Buffer.from("OKAY0005hello", "ascii");
    for (let cut = 0; cut < full.length; cut += 1)
      expect(readHostReply(full.subarray(0, cut)).status).toBe("pending");
    expect(readHostReply(full)).toEqual({
      status: "ok",
      payload: Buffer.from("hello"),
    });
  });

  it("returns the FAIL reason and rejects a malformed length", () => {
    expect(readHostReply(Buffer.from("FAIL0004nope"))).toEqual({
      status: "failed",
      reason: "nope",
    });
    expect(readHostReply(Buffer.from("OKAYzzzz")).status).toBe("failed");
    expect(readHostReply(Buffer.from("WHAT")).status).toBe("failed");
  });
});

describe("host queries against a fake adb server", () => {
  it("lists devices from host:devices-l", async () => {
    server = await startFakeAdbServer((service, connection) => {
      if (service === "host:devices-l") connection.reply(DEVICES_L);
    });
    const devices = await listDevices(at(server));
    expect(devices).toHaveLength(4);
    expect(server.connections[0]?.services).toEqual(["host:devices-l"]);
  });

  it("reads the negotiated feature set of one serial", async () => {
    server = await startFakeAdbServer((service, connection) => {
      if (service === "host-serial:127.0.0.1:56000:features")
        connection.reply("shell_v2,cmd,stat_v2,ls_v2,fixed_push_mkdir,apex");
    });
    const features = await deviceFeatures(at(server), "127.0.0.1:56000");
    expect([...features]).toEqual([
      "shell_v2",
      "cmd",
      "stat_v2",
      "ls_v2",
      "fixed_push_mkdir",
      "apex",
    ]);
  });

  it("reassembles a reply that arrives one byte at a time", async () => {
    server = await startFakeAdbServer((_service, connection) => {
      const bytes = Buffer.from("OKAY0008shell_v2", "ascii");
      let index = 0;
      const timer = setInterval(() => {
        connection.socket.write(bytes.subarray(index, index + 1));
        index += 1;
        if (index === bytes.length) clearInterval(timer);
      }, 1);
    });
    const features = await deviceFeatures(at(server), "127.0.0.1:56000");
    expect(features.has("shell_v2")).toBe(true);
  });

  it("turns FAIL into ADB_TARGET_REJECTED with the server's reason", async () => {
    server = await startFakeAdbServer((_service, connection) =>
      connection.fail("device '127.0.0.1:56009' not found"),
    );
    await expect(
      deviceFeatures(at(server), "127.0.0.1:56009"),
    ).rejects.toMatchObject({
      code: "ADB_TARGET_REJECTED",
      message: "device '127.0.0.1:56009' not found",
    });
  });

  it("times out instead of hanging when the server never answers", async () => {
    server = await startFakeAdbServer(() => undefined);
    await expect(
      adbHostQuery({ ...at(server), connectTimeoutMs: 50 }, "host:devices-l"),
    ).rejects.toMatchObject({ code: "ADB_UNAVAILABLE" });
  });

  it("refuses non-host services and non-loopback serials before dialling", async () => {
    server = await startFakeAdbServer(() => undefined);
    await expect(
      adbHostQuery(at(server), "host:transport:127.0.0.1:5555"),
    ).rejects.toMatchObject({ code: "ADB_PROTOCOL_ERROR" });
    await expect(adbHostQuery(at(server), "shell:id")).rejects.toMatchObject({
      code: "ADB_PROTOCOL_ERROR",
    });
    await expect(
      deviceFeatures(at(server), "10.0.0.5:5555"),
    ).rejects.toMatchObject({ code: "ADB_TARGET_REJECTED" });
    await expect(
      openAdbService({
        ...at(server),
        serial: "10.0.0.5:5555",
        service: "shell:",
      }),
    ).rejects.toMatchObject({ code: "ADB_TARGET_REJECTED" });
  });
});

describe("openAdbService", () => {
  it("switches transport, opens the service and returns coalesced bytes", async () => {
    server = await startFakeAdbServer((service, connection) => {
      if (service.startsWith("host:transport:")) connection.okay();
      else connection.socket.write("OKAYfirst-bytes");
    });
    const opened = await openAdbService({
      ...at(server),
      serial: "127.0.0.1:56000",
      service: "exec:echo",
    });
    expect(opened.leftover.toString()).toBe("first-bytes");
    expect(server.connections[0]?.services).toEqual([
      "host:transport:127.0.0.1:56000",
      "exec:echo",
    ]);
    opened.socket.destroy();
  });
});
