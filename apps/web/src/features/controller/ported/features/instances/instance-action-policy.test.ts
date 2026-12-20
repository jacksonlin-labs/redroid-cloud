import { describe, expect, it } from "vitest";
import type { Instance } from "@/features/controller/ported/lib/api";
import {
  canDeleteInstance,
  canPurgeInstance,
  canReconfigureInstance,
  canStartInstance,
  canStopInstance,
} from "./instance-action-policy";

const running = {
  id: "ins-running",
  displayName: "运行中的设备",
  logicalSerial: "redroid-ins-running",
  desiredState: "running",
  observedState: "available",
  healthState: "healthy",
  publicationState: "published",
  publish: true,
  adbPort: 56000,
  dataPath: "/srv/redroid/instances/ins-running/data",
  projectId: 20000,
  updatedAt: "2026-08-20T00:00:00Z",
} satisfies Instance;

describe("instance action policy", () => {
  // Purging removes what a delete left behind, and nothing else.
  it("offers purge only for a record that is fully deleted", () => {
    const deleted = {
      ...running,
      desiredState: "deleted",
      observedState: "deleted",
    } satisfies Instance;
    expect(canPurgeInstance(deleted)).toBe(true);
    expect(canDeleteInstance(deleted)).toBe(false);
    expect(canPurgeInstance(running)).toBe(false);
    expect(canPurgeInstance({ ...running, desiredState: "deleted" })).toBe(
      false,
    );
  });

  it("offers stop but never delete while an instance is running", () => {
    expect(canStartInstance(running)).toBe(false);
    expect(canStopInstance(running)).toBe(true);
    expect(canDeleteInstance(running)).toBe(false);
  });

  it("offers start and delete only after desired and observed states stop", () => {
    const stopped = {
      ...running,
      desiredState: "stopped",
      observedState: "stopped",
    } satisfies Instance;
    expect(canStartInstance(stopped)).toBe(true);
    expect(canStopInstance(stopped)).toBe(false);
    expect(canDeleteInstance(stopped)).toBe(true);
    expect(canDeleteInstance({ ...stopped, desiredState: "deleted" })).toBe(
      false,
    );
  });

  it("offers configuration changes only on settled instances", () => {
    expect(canReconfigureInstance(running)).toBe(true);
    expect(
      canReconfigureInstance({ ...running, observedState: "stopped" }),
    ).toBe(true);
    expect(canReconfigureInstance({ ...running, observedState: "error" })).toBe(
      true,
    );
    for (const observedState of [
      "creating",
      "starting",
      "rebuilding",
      "deleting",
      "deleted",
    ]) {
      expect(canReconfigureInstance({ ...running, observedState })).toBe(false);
    }
  });
});
