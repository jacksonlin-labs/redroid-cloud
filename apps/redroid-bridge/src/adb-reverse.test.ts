import { afterEach, describe, expect, it } from "vitest";

import { AdbReverse, parseReverseList } from "./adb-reverse.js";
import {
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

const SERIAL = "127.0.0.1:56000";

/** Transport OKAY, then `afterService` (bytes after the service request). */
const reverse = async (afterService: Buffer | string) => {
  server = await startFakeAdbServer((service, connection) => {
    if (service.startsWith("host:transport:")) connection.okay();
    else connection.socket.end(afterService);
  });
  return new AdbReverse({ host: "127.0.0.1", port: server.port });
};
const services = () => server?.connections.flatMap((c) => c.services) ?? [];

// Byte layouts as recorded on LAN (Android 13, adb 34.0.4); SR-T4 adds the
// recordings themselves.
describe("AdbReverse (构造)", () => {
  it("creates a forward and ignores the resolved port that follows", async () => {
    const adb = await reverse("OKAYOKAY000538622");
    await adb.create(SERIAL, 38622, 39001);
    expect(services()).toEqual([
      `host:transport:${SERIAL}`,
      "reverse:forward:norebind:tcp:38622;tcp:39001",
    ]);
  });

  it("reports the handler's FAIL reason", async () => {
    const adb = await reverse("OKAYFAIL001dcannot rebind existing socket");
    await expect(adb.create(SERIAL, 38622, 39001)).rejects.toMatchObject({
      code: "STF_COMMAND_FAILED",
      message: "cannot rebind existing socket",
    });
  });

  it("removes one forward and all forwards", async () => {
    const adb = await reverse("OKAYOKAY");
    await adb.remove(SERIAL, 38622);
    await adb.removeAll(SERIAL);
    expect(services()).toEqual([
      `host:transport:${SERIAL}`,
      "reverse:killforward:tcp:38622",
      `host:transport:${SERIAL}`,
      "reverse:killforward-all",
    ]);
  });

  it("lists forwards: the text follows the service OKAY with no status of its own", async () => {
    const adb = await reverse("OKAY001chost-66 tcp:38622 tcp:38622\n");
    await expect(adb.list(SERIAL)).resolves.toEqual([
      { remote: "tcp:38622", local: "tcp:38622" },
    ]);
  });

  it("lists nothing as an empty array", async () => {
    const adb = await reverse("OKAY0000");
    await expect(adb.list(SERIAL)).resolves.toEqual([]);
  });

  it("fails rather than hangs when the device closes mid-reply", async () => {
    const adb = await reverse("OKAY00");
    await expect(adb.list(SERIAL)).rejects.toMatchObject({
      code: "ADB_UNAVAILABLE",
    });
  });

  it("rejects ports outside 1–65535 and non-loopback serials before dialling", async () => {
    const adb = await reverse("OKAYOKAY");
    await expect(adb.create(SERIAL, 0, 1)).rejects.toMatchObject({
      code: "ADB_PROTOCOL_ERROR",
    });
    await expect(adb.create(SERIAL, 80, 70_000)).rejects.toMatchObject({
      code: "ADB_PROTOCOL_ERROR",
    });
    await expect(adb.removeAll("192.0.2.1:5555")).rejects.toMatchObject({
      code: "ADB_TARGET_REJECTED",
    });
    expect(services()).toEqual([]);
  });
});

describe("parseReverseList", () => {
  it("takes the last two tokens of each line", () => {
    expect(
      parseReverseList(
        "host-66 tcp:1 tcp:2\nhost-66 localabstract:x tcp:3\n\n",
      ),
    ).toEqual([
      { remote: "tcp:1", local: "tcp:2" },
      { remote: "localabstract:x", local: "tcp:3" },
    ]);
  });
});
