import { describe, expect, it, vi } from "vitest";

import type { DeviceChannel } from "./device-backend.js";
import { createNativeRemoteAdbBackend } from "./native-remote-adb.js";

const SESSION = "11111111-1111-4111-8111-111111111111";

const setup = () => {
  const audits: Array<[string, unknown]> = [];
  const channel = {
    grant: { controlSessionId: SESSION },
    audit: async (action: string, metadata?: unknown) => {
      audits.push([action, metadata]);
    },
  } as unknown as DeviceChannel;
  const platform = {
    remoteAdbOpenForChannel: vi.fn(async () => ({
      endpoint: "192.168.10.144:7600",
      expiresAt: "2026-10-03T01:00:00.000Z",
    })),
    remoteAdbCloseForChannel: vi.fn(async () => undefined),
  };
  const backend = createNativeRemoteAdbBackend(channel, platform, () =>
    Date.parse("2026-10-03T00:00:00.000Z"),
  );
  return { backend, platform, audits };
};

const message = (type: string) =>
  ({ version: 1, id: "m1", type, payload: {} }) as never;

describe("native remote-adb group (SR-T27)", () => {
  it("opens through the platform and acks the endpoint and deadline", async () => {
    const { backend, platform, audits } = setup();
    await expect(backend.handle(message("remote-debug.open"))).resolves.toEqual(
      {
        endpoint: "192.168.10.144:7600",
        expiresAt: "2026-10-03T01:00:00.000Z",
      },
    );
    expect(platform.remoteAdbOpenForChannel).toHaveBeenCalledWith(SESSION);
    expect(audits).toEqual([
      ["stf.control.remote-debug-open", { ttlSeconds: 3600 }],
    ]);
  });

  it("closes through the platform", async () => {
    const { backend, platform, audits } = setup();
    await expect(
      backend.handle(message("remote-debug.close")),
    ).resolves.toEqual({});
    expect(platform.remoteAdbCloseForChannel).toHaveBeenCalledWith(SESSION);
    expect(audits).toEqual([["stf.control.remote-debug-close", undefined]]);
  });

  it("does not audit an open the platform refused", async () => {
    const { backend, platform, audits } = setup();
    platform.remoteAdbOpenForChannel.mockRejectedValueOnce(
      Object.assign(new Error("no port"), {
        code: "REMOTE_ADB_PORT_EXHAUSTED",
      }),
    );
    await expect(
      backend.handle(message("remote-debug.open")),
    ).rejects.toMatchObject({ code: "REMOTE_ADB_PORT_EXHAUSTED" });
    expect(audits).toEqual([]);
  });

  it("refuses other messages and leaves the endpoint open on close", async () => {
    const { backend, platform } = setup();
    await expect(
      backend.handle(message("shell.command")),
    ).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
    await backend.close("session-closed");
    expect(platform.remoteAdbCloseForChannel).not.toHaveBeenCalled();
  });
});
