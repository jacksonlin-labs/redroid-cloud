import {
  assertDevicePath,
  assertPackageName,
  shellQuote,
  type DevicePort,
} from "@redroid/mcp-tools";
import { launchApp } from "@redroid/ui-automation";
import { batchActionSchema, type BatchAction } from "@redroid/shared";

import { actionFromJson, type AutomationStore } from "./store.js";
import type { ArtifactRegistry } from "./artifacts.js";
import type { AutomationTaskRunRecord, StepExecutor } from "./types.js";

const SHELL_TIMEOUT_MS = 15_000;
const INSTALL_TIMEOUT_MS = 120_000;
const TRANSFER_TIMEOUT_MS = 120_000;
const SCREENSHOT_TIMEOUT_MS = 30_000;

export class ActionExecutionError extends Error {
  constructor(
    message: string,
    readonly code:
      "FORBIDDEN" | "UNSUPPORTED" | "TIMEOUT" | "STEP_FAILED" = "STEP_FAILED",
  ) {
    super(message);
  }
}

export interface JobDeviceSession {
  endpoint: string;
  device: DevicePort;
}

export type JobDeviceFactory = (
  task: AutomationTaskRunRecord,
) => Promise<JobDeviceSession>;

const requireMethod = <Name extends keyof DevicePort>(
  device: DevicePort,
  name: Name,
): NonNullable<DevicePort[Name]> => {
  const method = device[name];
  if (typeof method !== "function")
    throw new ActionExecutionError(
      `设备适配器没有 ${String(name)}`,
      "UNSUPPORTED",
    );
  return method as NonNullable<DevicePort[Name]>;
};

const runShell = async (
  session: JobDeviceSession,
  command: string,
  timeoutMs = SHELL_TIMEOUT_MS,
) => {
  const result = await requireMethod(session.device, "shell")(
    session.endpoint,
    command,
    timeoutMs,
  );
  return result;
};

export class ActionExecutor implements StepExecutor {
  constructor(
    private readonly store: AutomationStore,
    private readonly devices: JobDeviceFactory,
    private readonly artifacts?: ArtifactRegistry,
  ) {}

  async execute(task: AutomationTaskRunRecord): Promise<void> {
    const job = await this.store.getJob(task.jobId);
    if (!job)
      throw new ActionExecutionError(
        `作业 ${task.jobId} 不存在`,
        "STEP_FAILED",
      );
    const parsed = batchActionSchema.safeParse(actionFromJson(job.actionJson));
    if (!parsed.success)
      throw new ActionExecutionError("作业动作无效", "STEP_FAILED");
    const session = await this.devices(task);
    await runAction(session, parsed.data, {
      artifacts: this.artifacts,
      jobId: task.jobId,
      taskRunId: task.id,
    });
  }
}

export type ActionArtifactContext = {
  artifacts?: ArtifactRegistry;
  jobId: string;
  taskRunId: string | null;
};

export const runAction = async (
  session: JobDeviceSession,
  action: BatchAction,
  context?: ActionArtifactContext,
): Promise<void> => {
  switch (action.type) {
    case "app.install": {
      const output = await requireMethod(session.device, "installContent")(
        session.endpoint,
        action.contentId,
        INSTALL_TIMEOUT_MS,
      );
      if (!/success/i.test(output))
        throw new ActionExecutionError(output || "安装失败", "STEP_FAILED");
      return;
    }
    case "app.uninstall": {
      const name = assertPackageName(action.packageName);
      const result = await runShell(session, `pm uninstall ${name}`);
      if (/failure/i.test(result.stdout))
        throw new ActionExecutionError(result.stdout.trim(), "STEP_FAILED");
      return;
    }
    case "app.launch": {
      const name = assertPackageName(action.packageName);
      try {
        await launchApp((command) => runShell(session, command), name, {
          clearTask: action.clearTask,
        });
      } catch (error) {
        throw new ActionExecutionError(
          error instanceof Error ? error.message : String(error),
          "STEP_FAILED",
        );
      }
      return;
    }
    case "app.stop": {
      const name = assertPackageName(action.packageName);
      await runShell(session, `am force-stop ${name}`);
      return;
    }
    case "file.push": {
      const remotePath = assertDevicePath(action.remotePath);
      await requireMethod(session.device, "pushContent")(
        session.endpoint,
        action.contentId,
        remotePath,
        TRANSFER_TIMEOUT_MS,
      );
      return;
    }
    case "settings.set": {
      await runShell(
        session,
        `settings put ${action.namespace} ${action.key} ${shellQuote(action.value)}`,
      );
      return;
    }
    case "screenshot.capture": {
      const shot = await requireMethod(session.device, "captureScreenshot")(
        session.endpoint,
        SCREENSHOT_TIMEOUT_MS,
      );
      if (context?.artifacts)
        await context.artifacts.put({
          jobId: context.jobId,
          taskRunId: context.taskRunId,
          kind: "screenshot",
          fileName: `${action.label ?? "screenshot"}.png`,
          contentType: "image/png",
          bytes: shot.png,
        });
      return;
    }
    case "device.reboot": {
      try {
        await runShell(session, "reboot");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/reset|closed|disconnect|timeout/i.test(message)) throw error;
      }
      return;
    }
  }
};
