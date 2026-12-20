/**
 * The native remote-adb group (SR-T27): the control channel's
 * `remote-debug.open` / `.close`. The platform owns the endpoint's life
 * (port, window, permanence, audit; 01 §5.11), so this group only asks it,
 * through 03 §3.6, and reports the result on the channel. The endpoint is
 * not closed with the channel: a permanent one outlives the browser, and the
 * release closes it.
 */

import type { Phase4ClientMessage } from "@redroid/redroid-contract";

import type { DeviceChannel, GroupBackend } from "./device-backend.js";

export interface RemoteAdbChannelPlatform {
  remoteAdbOpenForChannel(
    controlSessionId: string,
  ): Promise<{ endpoint: string; expiresAt: string }>;
  remoteAdbCloseForChannel(controlSessionId: string): Promise<void>;
}

const unsupported = () =>
  Object.assign(new Error("remote-adb group does not handle this message"), {
    code: "CAPABILITY_UNSUPPORTED",
  });

export const createNativeRemoteAdbBackend = (
  channel: DeviceChannel,
  platform: RemoteAdbChannelPlatform,
  now: () => number = Date.now,
): GroupBackend => ({
  async handle(message: Phase4ClientMessage) {
    const sessionId = channel.grant.controlSessionId;
    switch (message.type) {
      case "remote-debug.open": {
        const opened = await platform.remoteAdbOpenForChannel(sessionId);
        await channel.audit("stf.control.remote-debug-open", {
          ttlSeconds: Math.max(
            0,
            Math.round((Date.parse(opened.expiresAt) - now()) / 1000),
          ),
        });
        return { endpoint: opened.endpoint, expiresAt: opened.expiresAt };
      }
      case "remote-debug.close":
        await platform.remoteAdbCloseForChannel(sessionId);
        await channel.audit("stf.control.remote-debug-close");
        return {};
      default:
        throw unsupported();
    }
  },
  async close() {
    // The endpoint belongs to the control session, not to this channel.
  },
});
