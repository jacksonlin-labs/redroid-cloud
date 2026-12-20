import { afterEach, describe, expect, it } from "vitest";
import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import type { DeviceChannel } from "./device-backend.js";
import { createDeviceSessionFactory } from "./device-sessions.js";
import type { RemoteAdbChannelPlatform } from "./native-remote-adb.js";
import { Phase4UploadRegistry } from "./phase4-upload.js";
import { Phase5ContentRegistry } from "./phase5-content.js";
import {
  shellFrame,
  startFakeAdbServer,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

let server: FakeAdbServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

const grant = {
  serial: "127.0.0.1:56000",
  controlSessionId: "session-1",
  capabilities: ["shell"],
} as unknown as Phase4TicketGrant;
const channel = {
  grant,
  signal: new AbortController().signal,
  audit: async () => undefined,
} as unknown as DeviceChannel;

const registries = {
  uploadRegistry: new Phase4UploadRegistry("/tmp/sr-t8-device-sessions"),
  contentRegistry: new Phase5ContentRegistry(
    "/tmp/sr-t8-device-sessions/content",
  ),
};

const idlePlatform: RemoteAdbChannelPlatform = {
  remoteAdbOpenForChannel: async () => ({
    endpoint: "192.168.10.144:7600",
    expiresAt: "2099-01-01T00:00:00.000Z",
  }),
  remoteAdbCloseForChannel: async () => undefined,
};

/** A 5038 that answers the session-ready probe with `output`. */
const adbAnswering = async (output: string, commands: string[] = []) => {
  server = await startFakeAdbServer((service, connection) => {
    if (service.endsWith(":features")) connection.reply("shell_v2");
    else if (service.startsWith("host:transport:")) connection.okay();
    else if (service.startsWith("shell,v2,raw:")) {
      commands.push(service.slice("shell,v2,raw:".length));
      connection.socket.end(
        Buffer.concat([
          Buffer.from("OKAY"),
          shellFrame(1, output),
          shellFrame(3, Buffer.from([0])),
        ]),
      );
    }
  });
  return { host: "127.0.0.1", port: server.port };
};

describe("createDeviceSessionFactory", () => {
  it("serves a native screen sized from wm size, announcing only video/h264", async () => {
    const commands: string[] = [];
    const adb = await adbAnswering(
      "Physical size: 1080x2400\nOverride size: 720x1600\n1\n",
      commands,
    );
    const session = await createDeviceSessionFactory({
      remoteAdb: idlePlatform,
      native: { ...registries, adb },
    }).open(channel);
    expect(commands).toEqual(["wm size; settings get system user_rotation"]);
    expect(session.ready).toEqual({
      screen: { width: 720, height: 1600, rotation: 90 },
      screenFormats: ["video/h264"],
    });
    // One backend per group, none shared.
    expect(
      new Set([
        session.groups.commands,
        session.groups.screen,
        session.groups["remote-adb"],
      ]).size,
    ).toBe(3);
    expect(session.stats?.()).toEqual({ droppedFrames: 0 });
    await session.groups.screen.close("test");
  });

  it("serves remote-debug from the relay through the platform (SR-T27)", async () => {
    const adb = await adbAnswering("Physical size: 1080x2400\n0\n");
    const opened: string[] = [];
    const session = await createDeviceSessionFactory({
      remoteAdb: {
        ...idlePlatform,
        remoteAdbOpenForChannel: async (id) => {
          opened.push(id);
          return idlePlatform.remoteAdbOpenForChannel(id);
        },
      },
      native: { ...registries, adb },
    }).open(channel);
    await expect(
      session.groups["remote-adb"].handle({
        version: 1,
        id: "m1",
        type: "remote-debug.open",
        payload: {},
      } as never),
    ).resolves.toMatchObject({ endpoint: "192.168.10.144:7600" });
    expect(opened).toEqual(["session-1"]);
    await session.groups.screen.close("test");
  });

  it("fails the open when the screen size cannot be read", async () => {
    const adb = await adbAnswering("no display\n");
    await expect(
      createDeviceSessionFactory({
        remoteAdb: idlePlatform,
        native: { ...registries, adb },
      }).open(channel),
    ).rejects.toMatchObject({ code: "ADB_PROTOCOL_ERROR" });
  });
});
