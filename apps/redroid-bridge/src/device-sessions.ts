/**
 * Opens the device side of a control channel: the commands group over plain
 * ADB, the screen group over scrcpy, remote debugging through the relay
 * (SR-T37 removed the STF backend, so these are the only implementations).
 * The session-ready screen comes from `wm size` and `user_rotation`
 * (01 §5.3).
 */

import type {
  DeviceChannel,
  DeviceSession,
  DeviceSessionFactory,
  SessionReadyInfo,
} from "./device-backend.js";
import { AdbExecutor } from "./adb-exec.js";
import { DEFAULT_SCRCPY_PROFILE } from "./scrcpy-session.js";
import {
  createNativeCommandsBackend,
  type NativeCommandsOptions,
} from "./native-commands.js";
import {
  NativeScreen,
  readScreenInfo,
  SCREEN_FORMAT,
  type NativeScreenOptions,
} from "./native-screen.js";
import {
  createNativeRemoteAdbBackend,
  type RemoteAdbChannelPlatform,
} from "./native-remote-adb.js";

export interface DeviceSessionsOptions {
  /** The platform the remote-adb group asks (03 §3.6). */
  remoteAdb: RemoteAdbChannelPlatform;
  native: Omit<NativeCommandsOptions, "shells" | "executor">;
  /** The screen group; `adb` comes from `native`. */
  screen?: Omit<NativeScreenOptions, "adb">;
}

export const createDeviceSessionFactory = (
  options: DeviceSessionsOptions,
): DeviceSessionFactory => ({
  async open(channel: DeviceChannel): Promise<DeviceSession> {
    const ready: SessionReadyInfo = {
      screen: await readScreenInfo(
        new AdbExecutor(options.native.adb),
        channel.grant.serial,
      ),
      screenFormats: [SCREEN_FORMAT],
    };
    const screen = new NativeScreen(channel, {
      profile: DEFAULT_SCRCPY_PROFILE,
      ...options.screen,
      adb: options.native.adb,
    });
    return {
      ready,
      groups: {
        commands: createNativeCommandsBackend(channel, options.native),
        screen,
        "remote-adb": createNativeRemoteAdbBackend(channel, options.remoteAdb),
      },
      stats: () => ({ droppedFrames: screen.stats().droppedFrames }),
    };
  },
});
