import { beforeAll, describe, expect, it } from "vitest";

import i18n from "@/i18n";
import { workspaceEn, workspaceZh } from "@/locales/workspace";
import { deviceInfoGroups, deviceInfoText } from "./phase5-tools.js";

beforeAll(() => {
  i18n.addResourceBundle("zh-CN", "translation", workspaceZh, true, true);
  i18n.addResourceBundle("en", "translation", workspaceEn, true, true);
});

describe("workspace device info presentation", () => {
  it("covers every fact the bridge reports and never lists one twice", () => {
    const names = deviceInfoGroups.flatMap((group) =>
      group.fields.map(([name]) => name),
    );
    expect(new Set(names).size).toBe(names.length);
    // The exact field set emitted by the bridge's device-info.get handler.
    expect([...names].sort()).toEqual(
      [
        "abi",
        "airplaneMode",
        "battery",
        "cpuCores",
        "cpuFrequency",
        "cpuName",
        "displayDensity",
        "displayFps",
        "displayHeight",
        "displayInches",
        "displaySecure",
        "displayWidth",
        "displayXdpi",
        "displayYdpi",
        "manufacturer",
        "model",
        "networkConnected",
        "networkFailover",
        "networkRoaming",
        "networkSubtype",
        "networkType",
        "physicalDevice",
        "platform",
        "rotation",
        "romMb",
        "ramMb",
        "sdk",
        "serial",
        "sim",
        "version",
      ].sort(),
    );
  });

  it("separates hardware the container does not have from a missing reading", () => {
    expect(deviceInfoText({ state: "not-applicable", value: null })).toBe(
      "不适用",
    );
    expect(deviceInfoText({ state: "unknown", value: null })).toBe("—");
    expect(deviceInfoText(undefined)).toBe("—");
  });

  it("renders booleans and zero as readable values", () => {
    expect(deviceInfoText({ state: "supported", value: true })).toBe("是");
    expect(deviceInfoText({ state: "supported", value: false })).toBe("否");
    expect(deviceInfoText({ state: "supported", value: 0 })).toBe("0");
    expect(deviceInfoText({ state: "supported", value: "x86_64" })).toBe(
      "x86_64",
    );
  });
});
