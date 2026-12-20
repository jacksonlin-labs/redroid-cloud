import { describe, expect, it } from "vitest";

import { runAutomationTick, type WorkerTickFailure } from "./worker-tick.js";

describe("automation worker tick isolation", () => {
  it("still runs the webhook sub-tick when the agent sub-tick throws", async () => {
    const calls: string[] = [];
    const failures: WorkerTickFailure[] = [];
    const result = await runAutomationTick({
      jobs: async () => {
        calls.push("jobs");
        return 0;
      },
      agentRuns: async () => {
        calls.push("agent-runs");
        throw new Error('column reference "id" is ambiguous');
      },
      webhooks: async () => {
        calls.push("webhooks");
        return 1;
      },
      onFailure: (failure) => {
        failures.push(failure);
      },
    });

    expect(calls).toEqual(["jobs", "agent-runs", "webhooks"]);
    expect(result).toEqual({ jobClaimed: 0, agentClaimed: 0 });
    expect(failures).toEqual([
      {
        event: "platform.automation-worker",
        status: "tick-failed",
        subsystem: "agent-runs",
        error: 'column reference "id" is ambiguous',
      },
    ]);
  });
});
