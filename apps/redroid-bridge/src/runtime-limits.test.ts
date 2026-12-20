import { describe, expect, it } from "vitest";

import {
  bridgeRuntimeLimits,
  bridgeRemoteAdbRuntime,
  bridgeScreenRuntime,
  bridgeShellRuntime,
} from "./runtime-limits.js";

describe("Phase 6 Bridge runtime limits", () => {
  it("keeps the reviewed fail-closed defaults", () => {
    expect(bridgeRuntimeLimits({})).toEqual({
      maxMessageBytes: 65_536,
      maxBufferedBytes: 2_097_152,
      commandRatePerSecond: 120,
    });
  });

  it("accepts bounded deployment overrides", () => {
    expect(
      bridgeRuntimeLimits({
        REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES: "32768",
        REDROID_BRIDGE_WS_MAX_BUFFERED_BYTES: "1048576",
        REDROID_BRIDGE_WS_COMMAND_RATE_PER_SECOND: "60",
      }),
    ).toEqual({
      maxMessageBytes: 32_768,
      maxBufferedBytes: 1_048_576,
      commandRatePerSecond: 60,
    });
  });

  it.each([
    ["REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES", "262145"],
    ["REDROID_BRIDGE_WS_MAX_BUFFERED_BYTES", "65535"],
    ["REDROID_BRIDGE_WS_COMMAND_RATE_PER_SECOND", "0"],
    ["REDROID_BRIDGE_WS_COMMAND_RATE_PER_SECOND", "unbounded"],
  ])("rejects unsafe %s", (name, value) => {
    expect(() => bridgeRuntimeLimits({ [name]: value })).toThrow(name);
  });
});

describe("bridge shell runtime", () => {
  it("defaults to the local adb server on 5038", () => {
    expect(bridgeShellRuntime({})).toEqual({
      adbHost: "127.0.0.1",
      adbPort: 5038,
    });
  });

  it("accepts another loopback adb port", () => {
    expect(
      bridgeShellRuntime({
        REDROID_BRIDGE_ADB_PORT: "5037",
      }),
    ).toEqual({ adbHost: "127.0.0.1", adbPort: 5037 });
  });

  it("refuses an adb host that would leave the loopback", () => {
    expect(() =>
      bridgeShellRuntime({ REDROID_BRIDGE_ADB_HOST: "10.0.0.5" }),
    ).toThrow("loopback");
  });

  it("refuses an adb port outside the safe range", () => {
    expect(() => bridgeShellRuntime({ REDROID_BRIDGE_ADB_PORT: "80" })).toThrow(
      "REDROID_BRIDGE_ADB_PORT",
    );
  });
});

describe("bridge screen runtime (01 §5.3)", () => {
  it("defaults to 1280 / 4 Mbit/s / 30 fps and the device's own encoder", () => {
    expect(bridgeScreenRuntime({})).toEqual({
      maxSize: 1280,
      bitRate: 4_000_000,
      maxFps: 30,
    });
  });

  it("takes an encoder name and refuses one that could carry shell syntax", () => {
    expect(
      bridgeScreenRuntime({ REDROID_BRIDGE_SCREEN_ENCODER: "OMX.sr.invalid" }),
    ).toMatchObject({ encoder: "OMX.sr.invalid" });
    expect(
      bridgeScreenRuntime({ REDROID_BRIDGE_SCREEN_ENCODER: "  " }),
    ).not.toHaveProperty("encoder");
    for (const value of ["a b", "x;reboot", "$(id)", "-flag"])
      expect(() =>
        bridgeScreenRuntime({ REDROID_BRIDGE_SCREEN_ENCODER: value }),
      ).toThrow(/REDROID_BRIDGE_SCREEN_ENCODER/);
  });

  it("accepts only the documented max sizes", () => {
    expect(
      bridgeScreenRuntime({ REDROID_BRIDGE_SCREEN_MAX_SIZE: "1920" }).maxSize,
    ).toBe(1920);
    expect(() =>
      bridgeScreenRuntime({ REDROID_BRIDGE_SCREEN_MAX_SIZE: "1000" }),
    ).toThrow(/REDROID_BRIDGE_SCREEN_MAX_SIZE/);
  });
});

describe("bridgeRemoteAdbRuntime (03 §1.1)", () => {
  it("is off without a public host", () => {
    expect(bridgeRemoteAdbRuntime({})).toBeNull();
    expect(
      bridgeRemoteAdbRuntime({ REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST: " " }),
    ).toBeNull();
  });

  it("applies the defaults", () => {
    expect(
      bridgeRemoteAdbRuntime({
        REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST: "192.168.10.145",
      }),
    ).toEqual({
      bind: "0.0.0.0",
      ports: { min: 7400, max: 7499 },
      publicHost: "192.168.10.145",
      maxConnections: 4,
    });
  });

  it.each([
    ["REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST", "bad host!"],
    ["REDROID_BRIDGE_REMOTE_ADB_BIND", "::"],
    ["REDROID_BRIDGE_REMOTE_ADB_BIND", "256.0.0.1"],
    ["REDROID_BRIDGE_REMOTE_ADB_PORTS", "1000-1100"],
    ["REDROID_BRIDGE_REMOTE_ADB_PORTS", "7500-7400"],
    ["REDROID_BRIDGE_REMOTE_ADB_PORTS", "7000-8000"],
    ["REDROID_BRIDGE_REMOTE_ADB_PORTS", "7400"],
    ["REDROID_BRIDGE_REMOTE_ADB_MAX_CONNECTIONS", "17"],
    ["REDROID_BRIDGE_REMOTE_ADB_MAX_CONNECTIONS", "0"],
  ])("refuses %s=%s", (name, value) => {
    expect(() =>
      bridgeRemoteAdbRuntime({
        REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST: "redroid.example.com",
        [name]: value,
      }),
    ).toThrow(name);
  });

  it("accepts 1000 ports and the edges of the range", () => {
    expect(
      bridgeRemoteAdbRuntime({
        REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST: "h",
        REDROID_BRIDGE_REMOTE_ADB_PORTS: "64536-65535",
      })?.ports,
    ).toEqual({ min: 64536, max: 65535 });
  });
});
