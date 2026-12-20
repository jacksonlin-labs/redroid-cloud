import { describe, expect, it, vi } from "vitest";

import { PERMISSIONS } from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import { AutomationEngine } from "./engine.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";
import type { AutomationCatalog, BatchAction } from "./types.js";

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const ownerUserId = "00000000-0000-4000-8000-0000000000a2";
const contentId = "11111111-1111-4111-8111-111111111111";
const install: BatchAction = { type: "app.install", contentId };
const permissions = [
  PERMISSIONS.AUTOMATION_JOB_RUN,
  PERMISSIONS.CONTROL_APP_INSTALL,
];

const instances = (count: number, hostId = "host-a") =>
  Array.from({ length: count }, (_, index) => ({
    instanceId: `instance-${String(index + 1).padStart(2, "0")}`,
    hostId,
  }));

const catalogWith = (
  states: Record<string, "supported" | "unsupported" | "unknown" | "stale">,
): AutomationCatalog => ({
  async resolve(instanceIds) {
    return instanceIds.map((instanceId) => ({
      instanceId,
      hostId: "host-a",
    }));
  },
  async capability(instanceId) {
    return states[instanceId] ?? "supported";
  },
});

const harness = (input?: {
  catalog?: AutomationCatalog;
  limits?: { maxConcurrentJobs: number; maxDevicesPerHost: number };
  fail?: ReadonlySet<string>;
}) => {
  const occupancy = new MemoryOccupancy();
  const store = new MemoryAutomationStore(occupancy);
  const failed = input?.fail ?? new Set<string>();
  const engine = new AutomationEngine(
    store,
    occupancy,
    input?.limits ?? { maxConcurrentJobs: 32, maxDevicesPerHost: 32 },
    {
      async execute(task) {
        if (failed.has(task.instanceId))
          throw Object.assign(
            new Error(`install failed on ${task.instanceId}`),
            {
              code: "STEP_FAILED",
            },
          );
      },
    },
    input?.catalog,
  );
  return { occupancy, store, engine };
};

const create = (
  engine: AutomationEngine,
  instanceIds: readonly string[],
  extra?: { includeUnknown?: boolean; idempotencyKey?: string },
) =>
  engine.createJob({
    actorUserId,
    ownerUserId,
    actorPermissions: permissions,
    instanceIds,
    action: install,
    includeUnknown: extra?.includeUnknown,
    idempotencyKey: extra?.idempotencyKey,
  });

const drain = async (engine: AutomationEngine) => {
  for (let i = 0; i < 100; i += 1) {
    const claimed = await engine.tick();
    if (claimed === 0) return;
  }
  throw new Error("job did not drain");
};

describe("T11 batch jobs", () => {
  it("records per-device status when a 20-device install goes partial", async () => {
    const failed = new Set(["instance-03", "instance-11", "instance-20"]);
    const { engine } = harness({ fail: failed });
    const targets = instances(20);
    const job = await create(
      engine,
      targets.map((target) => target.instanceId),
    );

    await drain(engine);

    const view = await engine.getJob(job.id);
    expect(view.status).toBe("partial");
    expect(view.action).toEqual(install);
    expect(view.taskRuns).toHaveLength(20);
    for (const task of view.taskRuns) {
      if (failed.has(task.instanceId)) {
        expect(task.status).toBe("failed");
        expect(task.errorCode).toBe("STEP_FAILED");
      } else {
        expect(task.status).toBe("succeeded");
        expect(task.errorCode).toBeNull();
      }
    }
  });

  it("retries only failed devices and leaves original successes untouched", async () => {
    const failed = new Set(["instance-03", "instance-11"]);
    const { engine, store } = harness({ fail: failed });
    const instanceIds = instances(20).map((target) => target.instanceId);
    const job = await create(engine, instanceIds);
    await drain(engine);

    const retried = await engine.retryFailed(job.id, actorUserId);
    expect(retried.id).toBe(job.id);
    failed.clear();
    await drain(engine);

    const view = await engine.getJob(job.id);
    expect(view.status).toBe("succeeded");
    expect(view.taskRuns).toHaveLength(22);
    expect(
      view.taskRuns.filter((task) => task.status === "succeeded"),
    ).toHaveLength(20);
    expect(
      view.taskRuns.filter((task) => task.instanceId === "instance-01"),
    ).toHaveLength(1);
    expect(
      view.taskRuns.filter((task) => task.instanceId === "instance-03"),
    ).toEqual([
      expect.objectContaining({ attempt: 1, status: "failed" }),
      expect.objectContaining({ attempt: 2, status: "succeeded" }),
    ]);
    expect(store.taskRuns.size).toBe(22);
  });

  it("exposes queue depth on the job while the host cap holds extras", async () => {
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
      { execute: async () => held },
    );
    const job = await create(
      engine,
      instances(5).map((target) => target.instanceId),
    );
    const first = engine.tick();
    const second = engine.tick();
    await vi.waitFor(async () => {
      const tasks = (await engine.getJob(job.id)).taskRuns;
      expect(tasks.filter((task) => task.status === "running")).toHaveLength(2);
    });
    await expect(engine.tick()).resolves.toBe(0);

    const view = await engine.getJob(job.id);
    expect(view.status).toBe("running");
    expect(view.queue.depth).toBe(3);
    expect(
      Object.values(view.queue.hostRunning).reduce(
        (sum, count) => sum + count,
        0,
      ),
    ).toBe(2);
    release();
    await first;
    await second;
  });

  it("classifies dry-run targets as executable, inapplicable, or unknown", async () => {
    const catalog = catalogWith({
      "instance-01": "supported",
      "instance-02": "unsupported",
      "instance-03": "unknown",
      "instance-04": "stale",
    });
    const { engine } = harness({ catalog });
    const preview = await engine.dryRun({
      instanceIds: ["instance-01", "instance-02", "instance-03", "instance-04"],
      action: install,
    });
    expect(preview).toEqual({
      executable: ["instance-01"],
      inapplicable: [{ instanceId: "instance-02", reason: "unsupported" }],
      unknown: [
        { instanceId: "instance-03", reason: "unknown" },
        { instanceId: "instance-04", reason: "stale" },
      ],
    });
  });

  it("does not enqueue unknown devices unless the caller opts in", async () => {
    const catalog = catalogWith({
      "instance-01": "supported",
      "instance-02": "unknown",
      "instance-03": "unsupported",
    });
    const { engine } = harness({ catalog });
    const skipped = await create(engine, [
      "instance-01",
      "instance-02",
      "instance-03",
    ]);
    const skippedView = await engine.getJob(skipped.id);
    expect(skippedView.taskRuns.map((task) => task.instanceId).sort()).toEqual([
      "instance-01",
      "instance-03",
    ]);
    expect(
      skippedView.taskRuns.find((task) => task.instanceId === "instance-03"),
    ).toMatchObject({ status: "failed", errorCode: "UNSUPPORTED" });

    const included = await create(engine, ["instance-01", "instance-02"], {
      includeUnknown: true,
      idempotencyKey: "include-unknown-1",
    });
    expect(
      (await engine.getJob(included.id)).taskRuns.map(
        (task) => task.instanceId,
      ),
    ).toEqual(["instance-01", "instance-02"]);
  });

  it("reprobes stale devices once before planning, and only those", async () => {
    // LAN (T35): five minutes after anyone opened a device, every gated
    // action was "stale" and an SDK job was refused outright.
    const states: Record<string, "supported" | "unknown" | "stale"> = {
      "instance-01": "supported",
      "instance-02": "stale",
      "instance-03": "stale",
      "instance-04": "unknown",
    };
    const { engine } = harness({ catalog: catalogWith(states) });
    const reprobed: string[][] = [];
    const job = await engine.createJob({
      actorUserId,
      ownerUserId,
      actorPermissions: permissions,
      instanceIds: ["instance-01", "instance-02", "instance-03", "instance-04"],
      action: install,
      reprobeStale: async (instanceIds) => {
        reprobed.push(instanceIds);
        // One comes back fresh; the other device is gone and stays stale.
        states["instance-02"] = "supported";
      },
    });
    expect(reprobed).toEqual([["instance-02", "instance-03"]]);
    expect(
      (await engine.getJob(job.id)).taskRuns.map((task) => task.instanceId),
    ).toEqual(["instance-01", "instance-02"]);
  });

  it("leaves stale devices unknown when no reprobe is supplied", async () => {
    const { engine } = harness({
      catalog: catalogWith({ "instance-01": "stale" }),
    });
    await expect(create(engine, ["instance-01"])).rejects.toThrow(
      "没有可纳入作业的设备",
    );
  });

  it("replays an identical Idempotency-Key and rejects a conflicting one", async () => {
    const { engine } = harness();
    const first = await create(engine, ["instance-01"], {
      idempotencyKey: "install-batch-1",
    });
    const replay = await create(engine, ["instance-01"], {
      idempotencyKey: "install-batch-1",
    });
    expect(replay.id).toBe(first.id);
    await expect(
      create(engine, ["instance-02"], { idempotencyKey: "install-batch-1" }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
      status: 409,
    } satisfies Partial<PlatformError>);
  });
});
