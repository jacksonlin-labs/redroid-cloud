import { describe, expect, it } from "vitest";

import type { DevicePort } from "@redroid/mcp-tools";

import { ActionExecutor } from "./executor.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";
import {
  ArtifactRegistry,
  MemoryArtifactBlobStore,
  MemoryArtifactStore,
} from "./artifacts.js";

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const ownerUserId = "00000000-0000-4000-8000-0000000000a2";
const contentId = "11111111-1111-4111-8111-111111111111";

const fakeDevice = () => {
  const calls: string[] = [];
  const device: DevicePort = {
    async shell(_endpoint, command) {
      calls.push(command);
      return { stdout: "Success", exitCode: 0 };
    },
    async installContent(_endpoint, id) {
      calls.push(`install:${id}`);
      return "Success";
    },
    async pushContent(_endpoint, id, remotePath) {
      calls.push(`push:${id}:${remotePath}`);
      return remotePath;
    },
    async captureScreenshot() {
      calls.push("screenshot");
      return {
        png: Buffer.from("png"),
        downloadUrl: "https://bridge.test/shot",
        width: 1080,
        height: 1920,
      };
    },
  };
  return { device, calls };
};

describe("ActionExecutor", () => {
  it("maps app.install to DevicePort.installContent", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    const { device, calls } = fakeDevice();
    const executor = new ActionExecutor(store, async () => ({
      endpoint: "127.0.0.1:5555",
      device,
    }));
    const job = await store.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "app.install", contentId },
      targets: [{ instanceId: "instance-1", hostId: "local" }],
    });
    const [task] = await store.listTasks(job.id);
    await executor.execute(task!);
    expect(calls).toEqual([`install:${contentId}`]);
  });

  it("refuses a package name before issuing shell", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    const { device, calls } = fakeDevice();
    const executor = new ActionExecutor(store, async () => ({
      endpoint: "127.0.0.1:5555",
      device,
    }));
    const job = await store.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "app.launch", packageName: "com.example.app" },
      targets: [{ instanceId: "instance-1", hostId: "local" }],
    });
    job.actionJson.action = {
      type: "app.launch",
      packageName: "com.app; reboot",
    };
    const [task] = await store.listTasks(job.id);
    await expect(executor.execute(task!)).rejects.toThrow(/作业动作无效|包名/);
    expect(calls).toEqual([]);
  });

  it("stores a screenshot artifact when a registry is provided", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    const { device, calls } = fakeDevice();
    const artifacts = new ArtifactRegistry(
      new MemoryArtifactStore(),
      new MemoryArtifactBlobStore(),
    );
    const executor = new ActionExecutor(
      store,
      async () => ({
        endpoint: "127.0.0.1:5555",
        device,
      }),
      artifacts,
    );
    const job = await store.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture", label: "home" },
      targets: [{ instanceId: "instance-1", hostId: "local" }],
    });
    const [task] = await store.listTasks(job.id);
    await executor.execute(task!);
    expect(calls).toEqual(["screenshot"]);
    const listed = await artifacts.list(job.id);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      kind: "screenshot",
      fileName: "home.png",
      status: "available",
    });
  });
});
