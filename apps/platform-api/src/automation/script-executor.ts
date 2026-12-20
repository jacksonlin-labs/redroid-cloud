import { randomUUID } from "node:crypto";

import {
  assertCoordinate,
  newScreenshotContentId,
  resolveKeycode,
  type ToolContext,
  type VisionMatchQuery,
  type VisionOcrHit,
  type VisionPort,
} from "@redroid/mcp-tools";
import {
  developerModeEnabled,
  settingsShortcutTargets,
  type SettingsShortcutId,
} from "@redroid/redroid-contract";
import {
  launchApp,
  launchFailure,
  UiDriver,
  UiTimeoutError,
  type Selector,
} from "@redroid/ui-automation";
import {
  PERMISSIONS,
  type ScriptDefinition,
  type ScriptSelector,
  type ScriptStepPolicy,
  type ScriptStepWithPolicy,
  type ScriptWatcher,
} from "@redroid/shared";

import {
  SHELL_OUTPUT_LIMIT_BYTES,
  truncateUtf8,
  type ArtifactRegistry,
} from "./artifacts.js";
import {
  ActionExecutionError,
  runAction,
  type ActionArtifactContext,
  type JobDeviceSession,
} from "./executor.js";
import type { OccupancyPort, TaskErrorCode } from "./types.js";
import {
  runAgentLoop,
  type AgentLoopResult,
  type AgentStepSnapshot,
} from "./agent-loop.js";
import type {
  AgentRunAuditSink,
  AgentRunRecord,
  AgentRunStore,
  AgentStepRecord,
} from "./agent-runs.js";
import type { LlmTurn } from "./llm.js";

const DEFAULT_SLEEP = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const RETRYABLE_CODES: ReadonlySet<TaskErrorCode> = new Set([
  "TIMEOUT",
  "DEVICE_BUSY",
  "LEASE_TIMEOUT",
]);

const toSelector = (selector: ScriptSelector): Selector => ({
  ...selector,
  child: selector.child ? toSelector(selector.child) : undefined,
  sibling: selector.sibling ? toSelector(selector.sibling) : undefined,
});

export class ScriptStepError extends Error {
  constructor(
    message: string,
    readonly code: TaskErrorCode,
    readonly retryable: boolean,
    readonly stepId: string,
  ) {
    super(message);
    this.name = "ScriptStepError";
  }
}

export const shouldRetryScriptError = (
  error: ScriptStepError,
  policy: ScriptStepPolicy | undefined,
  failureCount: number,
): boolean => {
  if ((policy?.onFailure ?? "abort") !== "retry") return false;
  if (!error.retryable) return false;
  const times = policy?.retry?.times ?? 1;
  return failureCount <= times;
};

const classifyError = (error: unknown, stepId: string): ScriptStepError => {
  if (error instanceof ScriptStepError) return error;
  if (error instanceof UiTimeoutError)
    return new ScriptStepError(error.message, "TIMEOUT", true, stepId);
  if (error instanceof ActionExecutionError)
    return new ScriptStepError(
      error.message,
      error.code,
      RETRYABLE_CODES.has(error.code),
      stepId,
    );
  const message = error instanceof Error ? error.message : String(error);
  if (
    /reset|closed|disconnect|ECONNRESET|EPIPE|hang up|timed out|timeout/i.test(
      message,
    )
  )
    return new ScriptStepError(message, "TIMEOUT", true, stepId);
  if (/包名|路径|权限名|按键|元字符|占位符|参数/.test(message))
    return new ScriptStepError(message, "STEP_FAILED", false, stepId);
  return new ScriptStepError(message, "STEP_FAILED", false, stepId);
};

const interpolate = (
  template: string,
  args: Record<string, string>,
  stepId: string,
): string => {
  const rendered = template.replace(
    /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g,
    (match, name: string) => {
      if (!(name in args))
        throw new ScriptStepError(
          `缺少模板参数 ${name}（step id: ${stepId}）`,
          "STEP_FAILED",
          false,
          stepId,
        );
      return args[name] ?? match;
    },
  );
  if (/\{\{/.test(rendered))
    throw new ScriptStepError(
      `模板含有未替换的占位符（step id: ${stepId}）`,
      "STEP_FAILED",
      false,
      stepId,
    );
  return rendered;
};

export type ScriptAgentHost = {
  runs: AgentRunStore;
  resolveModelConfigId: (actorUserId: string) => Promise<string | null>;
  createLlm: (modelConfigId: string) => Promise<LlmTurn>;
  audit?: AgentRunAuditSink;
  acquireControl?: (input: {
    instanceId: string;
    actorUserId: string;
  }) => Promise<unknown>;
};

export type ScriptExecutorOptions = {
  sleep?: (ms: number) => Promise<void>;
  driver?: UiDriver;
  artifacts?: ArtifactRegistry;
  jobId?: string;
  taskRunId?: string | null;
  vision?: VisionPort;
  actorUserId?: string;
  actorLabel?: string;
  instanceId?: string;
  agent?: ScriptAgentHost;
};

const JOB_OWNED_OCCUPANCY: OccupancyPort = {
  async isHumanHolding() {
    return false;
  },
};

const nowIso = (): string => new Date().toISOString();

const jobDeviceToolContext = (
  session: JobDeviceSession,
  instanceId: string,
  vision?: VisionPort,
): ToolContext => ({
  platform: {
    listDevices: async () => [],
    lease: async () => {
      throw new Error("job agent must not lease");
    },
    release: async () => {
      throw new Error("job agent must not release");
    },
    heldLeases: () => [
      {
        instanceId,
        displayName: instanceId,
        controlSessionId: "job-device",
        endpoint: session.endpoint,
        expiresAt: null,
      },
    ],
  },
  device: session.device,
  vision,
  scopes: Object.values(PERMISSIONS),
  audit: () => undefined,
});

const snapshotToStep = (
  runId: string,
  snapshot: AgentStepSnapshot,
): AgentStepRecord => ({
  id: randomUUID(),
  runId,
  sequence: snapshot.sequence,
  toolName: snapshot.toolName,
  inputJson: snapshot.input,
  outputJson: snapshot.output,
  status: snapshot.status,
  errorMessage: snapshot.errorMessage,
  thinkingSummary: snapshot.thinkingSummary,
  resultSummary: snapshot.resultSummary,
  screenshotRef: snapshot.screenshotRef,
  createdAt: snapshot.createdAt,
  updatedAt: snapshot.createdAt,
});

const applyAgentLoop = (
  record: AgentRunRecord,
  result: AgentLoopResult,
): AgentRunRecord => ({
  ...record,
  status: result.status,
  tokenUsed: result.tokenUsed,
  startedAt: result.startedAt,
  finishedAt: result.finishedAt,
  updatedAt: result.finishedAt,
});

export class ScriptExecutor {
  private readonly driver: UiDriver;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly artifacts?: ArtifactRegistry;
  private readonly jobId?: string;
  private readonly taskRunId: string | null;
  private readonly vision?: VisionPort;
  private readonly actorUserId?: string;
  private readonly actorLabel?: string;
  private readonly instanceId?: string;
  private readonly agent?: ScriptAgentHost;

  constructor(
    private readonly session: JobDeviceSession,
    options: ScriptExecutorOptions = {},
  ) {
    this.driver =
      options.driver ?? new UiDriver(session.device, session.endpoint);
    this.sleep = options.sleep ?? DEFAULT_SLEEP;
    this.artifacts = options.artifacts;
    this.jobId = options.jobId;
    this.taskRunId = options.taskRunId ?? null;
    this.vision = options.vision;
    this.actorUserId = options.actorUserId;
    this.actorLabel = options.actorLabel;
    this.instanceId = options.instanceId;
    this.agent = options.agent;
  }

  async run(definition: ScriptDefinition): Promise<void> {
    const watchers = definition.watchers ?? [];
    for (const step of definition.steps) await this.runStep(step, watchers);
  }

  private async runStep(
    step: ScriptStepWithPolicy,
    watchers: readonly ScriptWatcher[],
  ): Promise<void> {
    const policy = step.policy;
    let failures = 0;
    for (;;) {
      try {
        await this.evalWatchers(watchers);
        await this.executeOnce(step, watchers);
        return;
      } catch (error) {
        const classified = classifyError(error, step.id);
        failures += 1;
        if ((policy?.onFailure ?? "abort") === "continue") return;
        if (shouldRetryScriptError(classified, policy, failures)) {
          await this.sleep(policy?.retry?.backoffMs ?? 0);
          continue;
        }
        throw classified;
      }
    }
  }

  private async evalWatchers(
    watchers: readonly ScriptWatcher[],
  ): Promise<void> {
    for (const watcher of watchers) {
      if (!(await this.driver.exists(toSelector(watcher.when)))) continue;
      if (watcher.do.type === "click") {
        await this.driver.click(toSelector(watcher.do.selector), {
          timeoutMs: 2_000,
        });
        continue;
      }
      const key = resolveKeycode(watcher.do.key);
      await this.shell(`input keyevent ${key}`);
    }
  }

  private async executeOnce(
    step: ScriptStepWithPolicy,
    watchers: readonly ScriptWatcher[],
  ): Promise<void> {
    switch (step.type) {
      case "ui.click":
        await this.driver.click(toSelector(step.selector), {
          timeoutMs: step.timeoutMs,
        });
        await this.recordUiTree(step.id);
        return;
      case "ui.setText":
        await this.driver.setText(toSelector(step.selector), step.value, {
          timeoutMs: step.timeoutMs,
        });
        await this.recordUiTree(step.id);
        return;
      case "ui.waitFor":
        await this.driver.waitFor(toSelector(step.selector), {
          timeoutMs: step.timeoutMs,
        });
        await this.recordUiTree(step.id);
        return;
      case "ui.waitGone":
        await this.driver.waitGone(toSelector(step.selector), {
          timeoutMs: step.timeoutMs,
        });
        await this.recordUiTree(step.id);
        return;
      case "ui.scrollTo":
        await this.driver.scrollTo(toSelector(step.selector), {
          timeoutMs: step.timeoutMs,
        });
        await this.recordUiTree(step.id);
        return;
      case "input.tap": {
        const x = assertCoordinate(step.x, "x");
        const y = assertCoordinate(step.y, "y");
        // Coordinate step by contract; selector actions use ui.click instead.
        await this.shell(`input tap ${x} ${y}`);
        return;
      }
      case "input.swipe": {
        const x1 = assertCoordinate(step.x1, "x1");
        const y1 = assertCoordinate(step.y1, "y1");
        const x2 = assertCoordinate(step.x2, "x2");
        const y2 = assertCoordinate(step.y2, "y2");
        const duration = step.durationMs ?? 300;
        await this.shell(`input swipe ${x1} ${y1} ${x2} ${y2} ${duration}`);
        return;
      }
      case "input.key": {
        const key = resolveKeycode(step.key);
        await this.shell(`input keyevent ${key}`);
        return;
      }
      case "app.launch":
        await runAction(this.session, {
          type: "app.launch",
          packageName: step.packageName,
          ...(step.clearTask ? { clearTask: true } : {}),
        });
        return;
      case "system.open":
        await this.openSystemTarget(step.target, step.id);
        return;
      case "app.stop":
        await runAction(this.session, {
          type: "app.stop",
          packageName: step.packageName,
        });
        return;
      case "app.install":
        await runAction(this.session, {
          type: "app.install",
          contentId: step.contentId,
        });
        return;
      case "app.uninstall":
        await runAction(this.session, {
          type: "app.uninstall",
          packageName: step.packageName,
        });
        return;
      case "app.grant":
        await this.driver.grantPermission(step.packageName, step.permission);
        return;
      case "app.clearData":
        await this.driver.clearAppData(step.packageName);
        return;
      case "file.push":
        await runAction(this.session, {
          type: "file.push",
          contentId: step.contentId,
          remotePath: step.remotePath,
        });
        return;
      case "shell.oneshot": {
        const command = interpolate(step.template, step.args, step.id);
        const result = await this.shellResult(command);
        await this.recordShell(step.id, result.stdout);
        if (result.exitCode !== 0)
          throw new ScriptStepError(
            `shell.oneshot 失败：exitCode=${result.exitCode} stdout=${result.stdout.slice(0, 500)}`,
            "STEP_FAILED",
            false,
            step.id,
          );
        return;
      }
      case "settings.set":
        await runAction(this.session, {
          type: "settings.set",
          namespace: step.namespace,
          key: step.key,
          value: step.value,
        });
        return;
      case "screenshot.capture":
        await runAction(
          this.session,
          {
            type: "screenshot.capture",
            label: step.label,
          },
          this.artifactContext(),
        );
        return;
      case "wait.delay":
        await this.sleep(step.ms);
        return;
      case "wait.ready": {
        const timeoutMs = step.timeoutMs ?? 10_000;
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const state = await this.driver.uiState();
          if (state.screenOn && !state.locked) return;
          if (Date.now() >= deadline)
            throw new ScriptStepError(
              `等待设备就绪超时（${timeoutMs}ms）`,
              "TIMEOUT",
              true,
              step.id,
            );
          await this.sleep(300);
        }
      }
      case "control.ifExists": {
        const hit = await this.driver.exists(toSelector(step.selector));
        const branch = hit ? step.then : (step.else ?? []);
        for (const child of branch) await this.runStep(child, watchers);
        return;
      }
      case "control.repeat":
        for (let index = 0; index < step.times; index += 1) {
          for (const child of step.steps) await this.runStep(child, watchers);
        }
        return;
      case "agent":
        await this.runNestedAgent(step, watchers);
        return;
      case "image.waitFor":
        await this.waitForImage(step);
        return;
      case "image.click": {
        const hit = await this.waitForImage(step);
        const x = assertCoordinate(hit.x, "x");
        const y = assertCoordinate(hit.y, "y");
        // Template match has no selector; the tap target is the vision-worker box.
        await this.shell(`input tap ${x} ${y}`);
        return;
      }
      case "ocr.waitFor":
        await this.waitForOcr(step);
        return;
      case "ocr.click": {
        const hit = await this.waitForOcr(step);
        const x = assertCoordinate(hit.x, "x");
        const y = assertCoordinate(hit.y, "y");
        // OCR text is not on the UI dump tree; the tap target is the box centre.
        await this.shell(`input tap ${x} ${y}`);
        return;
      }
    }
  }

  private missingModelConfig(stepId: string): ScriptStepError {
    return new ScriptStepError("缺少模型配置", "STEP_FAILED", false, stepId);
  }

  private async runNestedAgent(
    step: Extract<ScriptStepWithPolicy, { type: "agent" }>,
    watchers: readonly ScriptWatcher[],
  ): Promise<void> {
    const host = this.agent;
    const actorUserId = this.actorUserId;
    const instanceId = this.instanceId;
    if (!host || !actorUserId || !instanceId)
      throw this.missingModelConfig(step.id);
    const modelConfigId = await host.resolveModelConfigId(actorUserId);
    if (!modelConfigId) throw this.missingModelConfig(step.id);
    let llm: LlmTurn;
    try {
      llm = await host.createLlm(modelConfigId);
    } catch (error) {
      throw new ScriptStepError(
        error instanceof Error ? error.message : "缺少模型配置",
        "STEP_FAILED",
        false,
        step.id,
      );
    }
    const timestamp = nowIso();
    const record = await host.runs.insert({
      id: randomUUID(),
      jobId: this.jobId ?? null,
      modelConfigId,
      actorUserId,
      instanceId,
      goal: step.goal,
      status: "running",
      allowDestructive: step.allowDestructive === true,
      maxSteps: step.maxSteps ?? null,
      maxDurationMs: null,
      tokenBudget: null,
      tokenUsed: 0,
      vision: this.vision !== undefined,
      cancelRequested: false,
      takeoverRequested: false,
      watchers: [...watchers],
      materializedScriptId: null,
      controlSessionId: null,
      parentTaskRunId: this.taskRunId,
      startedAt: timestamp,
      finishedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    if (host.audit) {
      await host.audit.record({
        actorId: actorUserId,
        actorLabel: this.actorLabel ?? actorUserId,
        action: "agent.run.created",
        targetId: record.id,
        correlationId: record.id,
        metadata: {
          instanceId,
          modelConfigId,
          parentTaskRunId: record.parentTaskRunId,
          executor: "system",
        },
      });
    }
    const result = await runAgentLoop({
      instanceId,
      goal: step.goal,
      llm,
      context: jobDeviceToolContext(this.session, instanceId, this.vision),
      occupancy: JOB_OWNED_OCCUPANCY,
      allowDestructive: step.allowDestructive === true,
      maxSteps: step.maxSteps,
      vision: this.vision !== undefined,
      watchers,
      onStep: async (snapshot) => {
        await host.runs.appendStep(snapshotToStep(record.id, snapshot));
      },
    });
    const finished = applyAgentLoop(record, result);
    await host.runs.update(finished);
    if (host.audit) {
      await host.audit.record({
        actorId: actorUserId,
        actorLabel: this.actorLabel ?? actorUserId,
        action: "agent.run.finished",
        targetId: record.id,
        correlationId: record.id,
        metadata: {
          instanceId,
          tokenUsed: result.tokenUsed,
          status: result.status,
          executor: "system",
        },
      });
    }
    if (result.status === "succeeded") return;
    throw new ScriptStepError(
      `agent 步骤结束为 ${result.status}`,
      result.status === "budget_exhausted" ? "TIMEOUT" : "STEP_FAILED",
      result.status === "budget_exhausted",
      step.id,
    );
  }

  private async waitForImage(
    step: Extract<
      ScriptStepWithPolicy,
      { type: "image.waitFor" | "image.click" }
    >,
  ) {
    if (!this.vision)
      throw new ScriptStepError(
        "vision-worker 未配置",
        "UNSUPPORTED",
        false,
        step.id,
      );
    const timeoutMs = step.timeoutMs ?? 10_000;
    const deadline = Date.now() + timeoutMs;
    let intervalMs = 300;
    let lastScore = 0;
    const queryBase: Omit<
      VisionMatchQuery,
      "screenshotContentId" | "screenshotPng"
    > = {
      templateContentId: step.templateContentId,
      method: step.method ?? "template",
      ...(step.threshold !== undefined ? { threshold: step.threshold } : {}),
      ...(step.area ? { area: step.area } : {}),
    };
    for (;;) {
      const shot = await this.capturePng();
      const result = await this.vision.match({
        ...queryBase,
        screenshotContentId: shot.contentId,
        screenshotPng: shot.png,
      });
      lastScore = result.score;
      if (result.matched) return result;
      if (Date.now() >= deadline)
        throw new ScriptStepError(
          `等待图像模板超时（${timeoutMs}ms）score=${lastScore.toFixed(4)} template=${step.templateContentId}`,
          "TIMEOUT",
          true,
          step.id,
        );
      const remaining = deadline - Date.now();
      await this.sleep(Math.min(intervalMs, remaining));
      intervalMs = Math.min(intervalMs * 1.6, 2_000);
    }
  }

  private async waitForOcr(
    step: Extract<ScriptStepWithPolicy, { type: "ocr.waitFor" | "ocr.click" }>,
  ): Promise<VisionOcrHit> {
    const ocr = this.vision?.ocr;
    if (typeof ocr !== "function")
      throw new ScriptStepError(
        "OCR 后端未配置",
        "UNSUPPORTED",
        false,
        step.id,
      );
    const timeoutMs = step.timeoutMs ?? 10_000;
    const deadline = Date.now() + timeoutMs;
    let intervalMs = 300;
    let lastScore = 0;
    for (;;) {
      const shot = await this.capturePng();
      const result = await ocr({
        screenshotContentId: shot.contentId,
        screenshotPng: shot.png,
        ...step.ocr,
        ...(step.threshold !== undefined ? { threshold: step.threshold } : {}),
        ...(step.area ? { area: step.area } : {}),
      });
      const hit = result.hits[0];
      if (hit) return hit;
      lastScore = result.hits.reduce(
        (best, item) => Math.max(best, item.score),
        0,
      );
      if (Date.now() >= deadline)
        throw new ScriptStepError(
          `等待 OCR 文本超时（${timeoutMs}ms）score=${lastScore.toFixed(4)} ocr=${JSON.stringify(step.ocr)}`,
          "TIMEOUT",
          true,
          step.id,
        );
      const remaining = deadline - Date.now();
      await this.sleep(Math.min(intervalMs, remaining));
      intervalMs = Math.min(intervalMs * 1.6, 2_000);
    }
  }

  private async capturePng(): Promise<{
    png: Buffer;
    contentId: string;
  }> {
    const capture = this.session.device.captureScreenshot;
    if (typeof capture !== "function")
      throw new ScriptStepError(
        "设备适配器没有 captureScreenshot",
        "UNSUPPORTED",
        false,
        "image",
      );
    const shot = await capture(this.session.endpoint, 30_000);
    return {
      png: shot.png,
      contentId: shot.contentId ?? newScreenshotContentId(),
    };
  }

  /**
   * A recorded quick-launch button, opened the way the workspace opens it
   * (same table), but from the page's root so a replay does not depend on
   * where that app was left. Developer options fail loudly while developer
   * mode is off; the live button sends the operator to About phone instead.
   */
  private async openSystemTarget(
    id: SettingsShortcutId,
    stepId: string,
  ): Promise<void> {
    const target = settingsShortcutTargets[id];
    if ("requiresDeveloperMode" in target && target.requiresDeveloperMode) {
      const flag = await this.shellResult(
        "settings get global development_settings_enabled",
      );
      if (!developerModeEnabled(flag.stdout))
        throw new ScriptStepError(
          "开发者模式未开启，无法打开开发者选项",
          "STEP_FAILED",
          false,
          stepId,
        );
    }
    let failure: string | null;
    if ("packageName" in target) {
      try {
        await launchApp(
          (command) => this.shellResult(command),
          target.packageName,
          { clearTask: true },
        );
        failure = null;
      } catch (error) {
        failure = `${target.missing}：${error instanceof Error ? error.message : String(error)}`;
      }
    } else {
      const started = await this.shellResult(
        `am start -W --activity-clear-task ${target.intent} 2>&1`,
      );
      failure = launchFailure(started.stdout);
      if (failure && "missing" in target)
        failure = `${target.missing}：${failure}`;
    }
    if (failure)
      throw new ScriptStepError(
        `打开 ${id} 失败：${failure}`,
        "STEP_FAILED",
        false,
        stepId,
      );
  }

  private async shell(command: string): Promise<void> {
    const result = await this.shellResult(command);
    if (result.exitCode !== 0)
      throw new Error(
        `shell 失败：exitCode=${result.exitCode} stdout=${result.stdout.slice(0, 500)} command=${command}`,
      );
  }

  private async shellResult(command: string) {
    const shell = this.session.device.shell;
    if (typeof shell !== "function")
      throw new ScriptStepError(
        "设备适配器没有 shell",
        "UNSUPPORTED",
        false,
        "shell",
      );
    return shell(this.session.endpoint, command, 15_000);
  }

  private artifactContext(): ActionArtifactContext | undefined {
    if (!this.artifacts || !this.jobId) return undefined;
    return {
      artifacts: this.artifacts,
      jobId: this.jobId,
      taskRunId: this.taskRunId,
    };
  }

  private async recordUiTree(stepId: string): Promise<void> {
    if (!this.artifacts || !this.jobId) return;
    const tree = await this.driver.dump();
    await this.artifacts.put({
      jobId: this.jobId,
      taskRunId: this.taskRunId,
      kind: "ui-tree",
      fileName: `ui-tree-${stepId}.json`,
      contentType: "application/json",
      bytes: Buffer.from(JSON.stringify(tree), "utf8"),
    });
  }

  private async recordShell(stepId: string, stdout: string): Promise<void> {
    if (!this.artifacts || !this.jobId) return;
    await this.artifacts.put({
      jobId: this.jobId,
      taskRunId: this.taskRunId,
      kind: "shell",
      fileName: `shell-${stepId}.txt`,
      contentType: "text/plain; charset=utf-8",
      bytes: truncateUtf8(stdout, SHELL_OUTPUT_LIMIT_BYTES),
    });
  }
}
