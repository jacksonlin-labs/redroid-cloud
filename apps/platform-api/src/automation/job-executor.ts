import type { VisionPort } from "@redroid/mcp-tools";

import { ScriptExecutor, type ScriptAgentHost } from "./script-executor.js";
import {
  ActionExecutor,
  ActionExecutionError,
  type JobDeviceFactory,
} from "./executor.js";
import type { ArtifactRegistry } from "./artifacts.js";
import { scriptJobFromJson, type AutomationStore } from "./store.js";
import type { AutomationTaskRunRecord, StepExecutor } from "./types.js";
import type { AgentRunAuditSink, AgentRunStore } from "./agent-runs.js";
import {
  resolveTenantDefaultModelConfig,
  type AgentModelConfigStore,
} from "./model-configs.js";
import type { LlmTurn } from "./llm.js";

export type ScriptAgentDeps = {
  runs: AgentRunStore;
  models: AgentModelConfigStore;
  createLlm: (modelConfigId: string) => Promise<LlmTurn>;
  audit?: AgentRunAuditSink;
};

export class DispatchingJobExecutor implements StepExecutor {
  private readonly actions: ActionExecutor;

  constructor(
    private readonly store: AutomationStore,
    private readonly devices: JobDeviceFactory,
    private readonly artifacts?: ArtifactRegistry,
    private readonly vision?: VisionPort,
    private readonly agent?: ScriptAgentDeps,
  ) {
    this.actions = new ActionExecutor(store, devices, artifacts);
  }

  async execute(task: AutomationTaskRunRecord): Promise<void> {
    const job = await this.store.getJob(task.jobId);
    if (!job)
      throw new ActionExecutionError(
        `作业 ${task.jobId} 不存在`,
        "STEP_FAILED",
      );
    const script = scriptJobFromJson(job.actionJson);
    if (!script) {
      await this.actions.execute(task);
      return;
    }
    const session = await this.devices(task);
    const agentDeps = this.agent;
    const agentHost: ScriptAgentHost | undefined = agentDeps
      ? {
          runs: agentDeps.runs,
          resolveModelConfigId: async (actorUserId) => {
            const configs = await agentDeps.models.list();
            return (
              resolveTenantDefaultModelConfig(configs, actorUserId)?.id ?? null
            );
          },
          createLlm: agentDeps.createLlm,
          audit: agentDeps.audit,
        }
      : undefined;
    const executor = new ScriptExecutor(session, {
      artifacts: this.artifacts,
      jobId: job.id,
      taskRunId: task.id,
      vision: this.vision,
      actorUserId: job.actorUserId,
      actorLabel: job.actorUserId,
      instanceId: task.instanceId,
      agent: agentHost,
    });
    await executor.run(script.definition);
  }
}
