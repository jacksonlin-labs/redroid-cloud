import { describe, expect, it } from "vitest";
import type { Instance } from "@/features/controller/ported/lib/api";
import { instanceBusinessState } from "./instance-business-state";

const instance = (overrides: Partial<Instance> = {}): Instance => ({
  id: "ins-one",
  displayName: "Android 14-Pixel 10 Pro",
  logicalSerial: "rd-one",
  desiredState: "running",
  observedState: "available",
  healthState: "healthy",
  publicationState: "published",
  publish: true,
  adbPort: 56000,
  dataPath: "/srv/redroid/instances/ins-one/data",
  projectId: 20000,
  updatedAt: "2026-08-20T00:00:00Z",
  ...overrides,
});

describe("instance business state", () => {
  it("shows a stopped instance as stopped even when health probes are unknown", () => {
    expect(
      instanceBusinessState(
        instance({
          desiredState: "stopped",
          observedState: "stopped",
          healthState: "unknown",
          publicationState: "unpublished",
        }),
      ),
    ).toMatchObject({ filter: "stopped", label: "已停止" });
  });

  it("uses a clear abnormal label only for actual failures", () => {
    expect(
      instanceBusinessState(
        instance({ observedState: "error", healthState: "unhealthy" }),
      ),
    ).toMatchObject({ filter: "attention", label: "运行异常" });
  });

  it("keeps a requested stop in processing until the container is stopped", () => {
    expect(
      instanceBusinessState(
        instance({ desiredState: "stopped", observedState: "available" }),
      ),
    ).toMatchObject({ filter: "processing", label: "处理中" });
  });

  it("treats an unknown running observation as state synchronization", () => {
    expect(
      instanceBusinessState(
        instance({ observedState: "unknown", healthState: "unknown" }),
      ),
    ).toMatchObject({ filter: "processing", label: "状态确认中" });
  });
});
