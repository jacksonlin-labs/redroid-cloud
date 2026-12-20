import { describe, expect, it } from "vitest";
import type { Instance } from "@/features/controller/ported/lib/api";
import {
  buildConfigurationPatch,
  configurationImpact,
  currentConfigurationValues,
} from "./reconfigure-patch";

const instance = {
  id: "ins-one",
  displayName: "测试实例",
  logicalSerial: "redroid-ins-one",
  desiredState: "running",
  observedState: "available",
  healthState: "healthy",
  publicationState: "published",
  publish: true,
  proxyProfileId: "corp-http",
  cpuMillicores: 2000,
  memoryBytes: 3 * 1024 ** 3,
  memorySwapBytes: 3 * 1024 ** 3,
  pidsLimit: 4096,
  diskBytes: 10 * 1024 ** 3,
  inodeLimit: 1_000_000,
  bootProfile: {
    width: 1080,
    height: 2400,
    dpi: 420,
    fps: 60,
    gpuMode: "guest",
  },
  hardwareCustomized: false,
  adbPort: 56000,
  dataPath: "/srv/redroid/instances/ins-one/data",
  projectId: 20000,
  updatedAt: "2026-08-20T00:00:00Z",
} satisfies Instance;

describe("reconfigure patch", () => {
  it("reads the effective configuration in the units the form edits", () => {
    expect(currentConfigurationValues(instance)).toEqual({
      cpuCores: 2,
      memoryGiB: 3,
      swapGiB: 3,
      pidsLimit: 4096,
      diskGiB: 10,
      inodeLimit: 1_000_000,
      width: 1080,
      height: 2400,
      dpi: 420,
      fps: 60,
      gpuMode: "guest",
      proxyProfileId: "corp-http",
      publish: true,
    });
  });

  it("sends only the fields the operator actually moved", () => {
    const current = currentConfigurationValues(instance);
    expect(
      buildConfigurationPatch({ ...current, memoryGiB: 6 }, current),
    ).toEqual({ memoryBytes: 6 * 1024 ** 3 });
    expect(buildConfigurationPatch(current, current)).toEqual({});
  });

  it("sends the whole boot profile when any display field moves", () => {
    const current = currentConfigurationValues(instance);
    expect(buildConfigurationPatch({ ...current, dpi: 560 }, current)).toEqual({
      bootProfile: {
        width: 1080,
        height: 2400,
        dpi: 560,
        fps: 60,
        gpuMode: "guest",
      },
    });
  });

  it("sends an empty proxy id when the operator drops the proxy", () => {
    const current = currentConfigurationValues(instance);
    expect(
      buildConfigurationPatch({ ...current, proxyProfileId: "" }, current),
    ).toEqual({ proxyProfileId: "" });
  });

  it("classifies impact the way the Controller does", () => {
    expect(configurationImpact({ memoryBytes: 1 })).toEqual({
      recreate: true,
      quota: false,
      publication: false,
    });
    expect(configurationImpact({ proxyProfileId: "" })).toEqual({
      recreate: true,
      quota: false,
      publication: false,
    });
    expect(configurationImpact({ diskBytes: 1, inodeLimit: 2 })).toEqual({
      recreate: false,
      quota: true,
      publication: false,
    });
    expect(configurationImpact({ publish: false })).toEqual({
      recreate: false,
      quota: false,
      publication: true,
    });
  });

  it("falls back to the default display when the instance reports none", () => {
    const { bootProfile: _bootProfile, ...withoutBoot } = instance;
    const values = currentConfigurationValues(withoutBoot as Instance);
    expect(values.width).toBe(1080);
    expect(values.gpuMode).toBe("guest");
  });
});
