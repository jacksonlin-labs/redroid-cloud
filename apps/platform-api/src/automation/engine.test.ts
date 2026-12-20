import { describe, expect, it, vi } from "vitest";

import { PlatformError } from "../auth/errors.js";
import { AutomationEngine } from "./engine.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const ownerUserId = "00000000-0000-4000-8000-0000000000a2";

const harness = (limits?: {
  maxConcurrentJobs: number;
  maxDevicesPerHost: number;
}) => {
  const occupancy = new MemoryOccupancy();
  const store = new MemoryAutomationStore(occupancy);
  const engine = new AutomationEngine(
    store,
    occupancy,
    limits ?? { maxConcurrentJobs: 8, maxDevicesPerHost: 2 },
  );
  return { occupancy, store, engine };
};

describe("automation engine skeleton", () => {
  it("skips a human-occupied device and records DEVICE_BUSY", async () => {
    const { occupancy, store, engine } = harness();
    occupancy.occupy("instance-1");
    const job = await engine.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [{ instanceId: "instance-1", hostId: "host-a" }],
    });

    await expect(engine.tick()).resolves.toBe(1);

    const view = await engine.getJob(job.id);
    expect(view.status).toBe("failed");
    expect(view.taskRuns).toHaveLength(1);
    expect(view.taskRuns[0]).toMatchObject({
      instanceId: "instance-1",
      status: "failed",
      errorCode: "DEVICE_BUSY",
    });
    expect(store.stepRuns).toEqual([]);
  });

  it("gives a human wait and abort exits when a job already holds the instance", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const engine = new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 2 },
      {
        execute: async () => held,
      },
    );
    const job = await engine.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [{ instanceId: "instance-1", hostId: "host-a" }],
    });
    const running = engine.tick();
    await vi.waitFor(async () => {
      expect(await engine.inspect("instance-1")).toMatchObject({
        jobId: job.id,
        instanceId: "instance-1",
      });
    });

    await expect(
      engine.resolveHumanAcquire("instance-1", undefined, actorUserId),
    ).rejects.toMatchObject({
      code: "AUTOMATION_JOB_ACTIVE",
      status: 409,
      details: {
        jobId: job.id,
        choices: ["wait", "abort"],
        selected: null,
      },
    } satisfies Partial<PlatformError>);
    await expect(
      engine.resolveHumanAcquire("instance-1", "wait", actorUserId),
    ).rejects.toMatchObject({
      code: "AUTOMATION_JOB_ACTIVE",
      details: { selected: "wait", choices: ["wait", "abort"] },
    });
    expect((await engine.getJob(job.id)).status).toBe("running");

    await engine.resolveHumanAcquire("instance-1", "abort", actorUserId);
    expect((await engine.getJob(job.id)).status).toBe("cancelled");
    release();
    await running;
    expect(await engine.inspect("instance-1")).toBeNull();
  });

  it("lets only one of two workers execute the same task run", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    let entered = 0;
    let releaseFirst!: () => void;
    const firstHold = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const execute = async () => {
      entered += 1;
      if (entered === 1) await firstHold;
    };
    const workerA = new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 2 },
      { execute },
    );
    const workerB = new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 2 },
      { execute },
    );
    const job = await workerA.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [{ instanceId: "instance-1", hostId: "host-a" }],
    });

    const first = workerA.tick();
    await vi.waitFor(() => {
      expect(entered).toBe(1);
    });
    await expect(workerB.tick()).resolves.toBe(0);
    releaseFirst();
    await first;

    expect(entered).toBe(1);
    expect(store.stepRuns.map((step) => step.taskRunId)).toEqual([
      (await workerA.getJob(job.id)).taskRuns[0]!.id,
    ]);
    expect(store.stepRuns).toHaveLength(1);
  });

  it("queues extra jobs when the global concurrency cap is full", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const engine = new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 1, maxDevicesPerHost: 8 },
      { execute: async () => held },
    );
    const first = await engine.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [{ instanceId: "instance-1", hostId: "host-a" }],
    });
    const second = await engine.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [{ instanceId: "instance-2", hostId: "host-b" }],
    });
    const running = engine.tick();
    await vi.waitFor(async () => {
      expect((await engine.getJob(first.id)).status).toBe("running");
    });
    await expect(engine.tick()).resolves.toBe(0);
    expect((await engine.getJob(second.id)).status).toBe("queued");
    release();
    await running;
  });

  it("queues extra devices on the same host when the host cap is full", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const engine = new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 1 },
      { execute: async () => held },
    );
    const job = await engine.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [
        { instanceId: "instance-1", hostId: "host-a" },
        { instanceId: "instance-2", hostId: "host-a" },
      ],
    });
    const running = engine.tick();
    await vi.waitFor(async () => {
      const tasks = (await engine.getJob(job.id)).taskRuns;
      expect(tasks.filter((task) => task.status === "running")).toHaveLength(1);
    });
    await expect(engine.tick()).resolves.toBe(0);
    const tasks = (await engine.getJob(job.id)).taskRuns;
    expect(tasks.filter((task) => task.status === "queued")).toHaveLength(1);
    release();
    await running;
  });

  it("keeps a second job queued while another run holds the instance", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const engine = new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 8 },
      { execute: async () => held },
    );
    const first = await engine.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [{ instanceId: "instance-1", hostId: "host-a" }],
    });
    const second = await engine.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "screenshot.capture" },
      targets: [{ instanceId: "instance-1", hostId: "host-a" }],
    });
    const running = engine.tick();
    await vi.waitFor(async () => {
      expect(await engine.inspect("instance-1")).not.toBeNull();
    });
    await expect(engine.tick()).resolves.toBe(0);
    const holder = await engine.inspect("instance-1");
    const waitingId = holder?.jobId === first.id ? second.id : first.id;
    expect((await engine.getJob(waitingId)).status).toBe("queued");
    release();
    await running;
  });
});
