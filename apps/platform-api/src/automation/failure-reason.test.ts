import { describe, expect, it } from "vitest";

import { AutomationEngine } from "./engine.js";
import { ActionExecutionError } from "./executor.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";
import type { AutomationTaskRunRecord, StepExecutor } from "./types.js";

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const REASON =
  "STF_COMMAND_FAILED: 应用安装失败：Error: Failed to parse APK file: Requires newer sdk version #34 (current version is #33)";

describe("job failure reasons", () => {
  it("keeps why a task failed and shows it in the job view", async () => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    const executor: StepExecutor = {
      async execute(task: AutomationTaskRunRecord) {
        if (task.instanceId === "a13")
          throw new ActionExecutionError(REASON, "STEP_FAILED");
      },
    };
    const engine = new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 8 },
      executor,
    );
    const job = await engine.enqueue({
      actorUserId,
      ownerUserId: actorUserId,
      action: { type: "device.reboot" },
      targets: [
        { instanceId: "a13", hostId: "h" },
        { instanceId: "a14", hostId: "h" },
      ],
    });
    while ((await engine.tick()) > 0) {
      /* drain */
    }

    const view = await engine.getJob(job.id);
    expect(view.status).toBe("partial");
    const a13 = view.taskRuns.find((task) => task.instanceId === "a13");
    const a14 = view.taskRuns.find((task) => task.instanceId === "a14");
    expect(a13).toMatchObject({
      status: "failed",
      errorCode: "STEP_FAILED",
      errorMessage: REASON,
    });
    expect(a14).toMatchObject({ status: "succeeded", errorMessage: null });
    const steps = await store.listSteps(a13!.id);
    expect(steps).toEqual([
      expect.objectContaining({
        status: "failed",
        stepId: "device.reboot",
        errorMessage: REASON,
      }),
    ]);
  });
});
