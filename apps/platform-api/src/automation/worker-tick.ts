export type WorkerSubsystem = "jobs" | "agent-runs" | "webhooks";

export type WorkerTickFailure = {
  event: "platform.automation-worker";
  status: "tick-failed";
  subsystem: WorkerSubsystem;
  error: string;
};

const failureOf = (
  subsystem: WorkerSubsystem,
  error: unknown,
): WorkerTickFailure => ({
  event: "platform.automation-worker",
  status: "tick-failed",
  subsystem,
  error: error instanceof Error ? error.message : String(error),
});

export const runAutomationTick = async (input: {
  jobs: () => Promise<number>;
  agentRuns: () => Promise<number>;
  webhooks: (() => Promise<number>) | null;
  onFailure: (failure: WorkerTickFailure) => void;
}): Promise<{ jobClaimed: number; agentClaimed: number }> => {
  let jobClaimed = 0;
  try {
    jobClaimed = await input.jobs();
  } catch (error) {
    input.onFailure(failureOf("jobs", error));
  }

  let agentClaimed = 0;
  try {
    agentClaimed = await input.agentRuns();
  } catch (error) {
    input.onFailure(failureOf("agent-runs", error));
  }

  if (input.webhooks) {
    try {
      await input.webhooks();
    } catch (error) {
      input.onFailure(failureOf("webhooks", error));
    }
  }

  return { jobClaimed, agentClaimed };
};
