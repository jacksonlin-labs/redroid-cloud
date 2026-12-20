import { randomUUID } from "node:crypto";

import { batchActionSchema, parseScriptDefinition } from "@redroid/shared";

import type {
  BatchAction,
  EnqueueAction,
  JobScriptRef,
  JobTaskCounts,
  ScriptJobAction,
} from "./types.js";

import type {
  AutomationJobRecord,
  AutomationLimits,
  AutomationStepRunRecord,
  AutomationTaskRunRecord,
  EnqueueJobInput,
  JobStatus,
  OccupancyPort,
  OccupancyQuery,
  QueueSnapshot,
  TaskErrorCode,
  TaskStatus,
} from "./types.js";
import { RETRYABLE_ERROR_CODES } from "./types.js";

export interface AutomationStore {
  enqueue(input: EnqueueJobInput): Promise<AutomationJobRecord>;
  findByIdempotency(
    actorUserId: string,
    idempotencyKey: string,
  ): Promise<AutomationJobRecord | null>;
  retryFailed(jobId: string): Promise<AutomationTaskRunRecord[]>;
  listJobs(): Promise<AutomationJobRecord[]>;
  claim(limits: AutomationLimits): Promise<AutomationTaskRunRecord | null>;
  isHumanHolding(
    instanceId: string,
    options?: OccupancyQuery,
  ): Promise<boolean>;
  failTask(
    taskId: string,
    errorCode: TaskErrorCode,
  ): Promise<AutomationTaskRunRecord>;
  succeedTask(taskId: string): Promise<AutomationTaskRunRecord>;
  cancelTask(taskId: string): Promise<AutomationTaskRunRecord>;
  /** Defaults to a succeeded step; a failed one keeps why it failed. */
  insertStep(input: {
    taskRunId: string;
    stepId: string;
    sequence: number;
    status?: "succeeded" | "failed";
    errorMessage?: string | null;
  }): Promise<AutomationStepRunRecord>;
  listSteps(taskRunId: string): Promise<AutomationStepRunRecord[]>;
  getJob(jobId: string): Promise<AutomationJobRecord | null>;
  listTasks(jobId: string): Promise<AutomationTaskRunRecord[]>;
  runningLease(instanceId: string): Promise<AutomationTaskRunRecord | null>;
  queueSnapshot(): Promise<QueueSnapshot>;
  refreshJob(jobId: string): Promise<AutomationJobRecord>;
}

export const jobFingerprint = (
  action: EnqueueAction,
  instanceIds: readonly string[],
  includeUnknown: boolean,
): string =>
  JSON.stringify({
    action,
    instanceIds: [...instanceIds].sort(),
    includeUnknown,
  });

export const jobActionPayload = (
  input: EnqueueJobInput,
  hostByInstance: Record<string, string>,
): Record<string, unknown> => ({
  action: input.action,
  hostByInstance,
  includeUnknown: input.includeUnknown ?? false,
  fingerprint: jobFingerprint(
    input.action,
    input.targets.map((target) => target.instanceId),
    input.includeUnknown ?? false,
  ),
  ...(input.audit ? { audit: input.audit } : {}),
});

export const actionFromJson = (
  actionJson: Record<string, unknown>,
): BatchAction | null => {
  const parsed = batchActionSchema.safeParse(actionJson.action);
  return parsed.success ? parsed.data : null;
};

/**
 * The script reference alone, without parsing the frozen definition, so a
 * list of jobs never fails on one job's malformed definition.
 */
export const scriptRefFromJson = (
  actionJson: Record<string, unknown>,
): JobScriptRef | null => {
  const action = actionJson.action;
  if (!action || typeof action !== "object" || Array.isArray(action))
    return null;
  const record = action as Record<string, unknown>;
  if (
    record.type !== "script.run" ||
    typeof record.scriptId !== "string" ||
    typeof record.version !== "number"
  )
    return null;
  return { id: record.scriptId, version: record.version, name: null };
};

/** Per-device outcomes. A single device never ends "partial"; if one ever
 * did, it is not a success, so it counts as failed. */
export const taskCountsOf = (
  tasks: readonly { status: string }[],
): JobTaskCounts => {
  const counts: JobTaskCounts = {
    queued: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const task of tasks) {
    if (task.status in counts) counts[task.status as keyof JobTaskCounts] += 1;
    else if (task.status === "partial") counts.failed += 1;
  }
  return counts;
};

export const scriptJobFromJson = (
  actionJson: Record<string, unknown>,
): ScriptJobAction | null => {
  const action = actionJson.action;
  if (!action || typeof action !== "object" || Array.isArray(action))
    return null;
  const record = action as Record<string, unknown>;
  if (record.type !== "script.run") return null;
  if (typeof record.scriptId !== "string" || typeof record.version !== "number")
    return null;
  if (!record.definition || typeof record.definition !== "object") return null;
  try {
    return {
      type: "script.run",
      scriptId: record.scriptId,
      version: record.version,
      definition: parseScriptDefinition(record.definition),
    };
  } catch (error) {
    throw error instanceof Error ? error : new Error("脚本作业定义无效");
  }
};

const nowIso = () => new Date().toISOString();

const terminal = (status: TaskStatus) =>
  status === "succeeded" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "partial";

export class MemoryOccupancy implements OccupancyPort {
  readonly held = new Set<string>();
  readonly sessions = new Map<string, Set<string>>();

  occupy(instanceId: string, sessionId = "__default__"): void {
    this.held.add(instanceId);
    const current = this.sessions.get(instanceId) ?? new Set<string>();
    current.add(sessionId);
    this.sessions.set(instanceId, current);
  }

  release(instanceId: string, sessionId?: string): void {
    if (sessionId) {
      const current = this.sessions.get(instanceId);
      current?.delete(sessionId);
      if (!current || current.size === 0) {
        this.sessions.delete(instanceId);
        this.held.delete(instanceId);
      }
      return;
    }
    this.held.delete(instanceId);
    this.sessions.delete(instanceId);
  }

  async isHumanHolding(
    instanceId: string,
    options?: OccupancyQuery,
  ): Promise<boolean> {
    const current = this.sessions.get(instanceId);
    if (!current || current.size === 0) return this.held.has(instanceId);
    for (const sessionId of current) {
      if (sessionId !== options?.excludeControlSessionId) return true;
    }
    return false;
  }
}

export class MemoryAutomationStore implements AutomationStore {
  readonly jobs = new Map<string, AutomationJobRecord>();
  readonly taskRuns = new Map<string, AutomationTaskRunRecord>();
  readonly stepRuns: AutomationStepRunRecord[] = [];
  private claimTail: Promise<unknown> = Promise.resolve();
  private sequence = 0;

  constructor(private readonly occupancy: OccupancyPort) {}

  async enqueue(input: EnqueueJobInput): Promise<AutomationJobRecord> {
    if (input.targets.length === 0)
      throw new Error("automation job requires at least one target");
    const createdAt = new Date(
      1_704_067_200_000 + this.sequence++,
    ).toISOString();
    const hostByInstance = Object.fromEntries(
      input.targets.map((target) => [target.instanceId, target.hostId]),
    );
    const job: AutomationJobRecord = {
      id: randomUUID(),
      status: "queued",
      actorUserId: input.actorUserId,
      ownerUserId: input.ownerUserId,
      actionJson: jobActionPayload(input, hostByInstance),
      idempotencyKey: input.idempotencyKey ?? null,
      errorCode: null,
      startedAt: null,
      finishedAt: null,
      createdAt,
    };
    this.jobs.set(job.id, job);
    for (const target of input.targets) {
      const task: AutomationTaskRunRecord = {
        id: randomUUID(),
        jobId: job.id,
        instanceId: target.instanceId,
        hostId: target.hostId,
        attempt: 1,
        status: "queued",
        errorCode: null,
        startedAt: null,
        finishedAt: null,
        createdAt,
      };
      this.taskRuns.set(task.id, task);
    }
    return job;
  }

  async findByIdempotency(
    actorUserId: string,
    idempotencyKey: string,
  ): Promise<AutomationJobRecord | null> {
    return (
      [...this.jobs.values()].find(
        (job) =>
          job.actorUserId === actorUserId &&
          job.idempotencyKey === idempotencyKey,
      ) ?? null
    );
  }

  async retryFailed(jobId: string): Promise<AutomationTaskRunRecord[]> {
    const existing = await this.listTasks(jobId);
    const created: AutomationTaskRunRecord[] = [];
    const createdAt = new Date(
      1_704_067_200_000 + this.sequence++,
    ).toISOString();
    for (const task of existing) {
      if (task.status !== "failed") continue;
      if (!task.errorCode || !RETRYABLE_ERROR_CODES.has(task.errorCode))
        continue;
      if (
        existing.some(
          (item) =>
            item.instanceId === task.instanceId &&
            (item.status === "queued" || item.status === "running"),
        ) ||
        created.some((item) => item.instanceId === task.instanceId)
      )
        continue;
      const attempt =
        Math.max(
          ...existing
            .filter((item) => item.instanceId === task.instanceId)
            .map((item) => item.attempt),
        ) + 1;
      const next: AutomationTaskRunRecord = {
        id: randomUUID(),
        jobId,
        instanceId: task.instanceId,
        hostId: task.hostId,
        attempt,
        status: "queued",
        errorCode: null,
        startedAt: null,
        finishedAt: null,
        createdAt,
      };
      this.taskRuns.set(next.id, next);
      created.push(next);
    }
    return created;
  }

  async listJobs(): Promise<AutomationJobRecord[]> {
    return [...this.jobs.values()].sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt),
    );
  }

  async claim(
    limits: AutomationLimits,
  ): Promise<AutomationTaskRunRecord | null> {
    const claimed = this.claimTail.then(() => this.claimLocked(limits));
    this.claimTail = claimed.then(
      () => undefined,
      () => undefined,
    );
    return claimed;
  }

  private claimLocked(
    limits: AutomationLimits,
  ): AutomationTaskRunRecord | null {
    const queued = [...this.taskRuns.values()]
      .filter((task) => task.status === "queued")
      .sort((left, right) =>
        left.createdAt === right.createdAt
          ? left.id.localeCompare(right.id)
          : left.createdAt.localeCompare(right.createdAt),
      );
    for (const task of queued) {
      if (this.runningOnInstance(task.instanceId)) continue;
      if (this.runningJobCount() >= limits.maxConcurrentJobs) continue;
      if (this.runningOnHost(task.hostId) >= limits.maxDevicesPerHost) continue;
      const startedAt = nowIso();
      const next: AutomationTaskRunRecord = {
        ...task,
        status: "running",
        startedAt,
      };
      this.taskRuns.set(task.id, next);
      const job = this.jobs.get(task.jobId);
      if (job && job.status === "queued")
        this.jobs.set(job.id, {
          ...job,
          status: "running",
          startedAt: job.startedAt ?? startedAt,
        });
      return next;
    }
    return null;
  }

  async isHumanHolding(
    instanceId: string,
    options?: OccupancyQuery,
  ): Promise<boolean> {
    return this.occupancy.isHumanHolding(instanceId, options);
  }

  async failTask(
    taskId: string,
    errorCode: TaskErrorCode,
  ): Promise<AutomationTaskRunRecord> {
    return this.finishTask(taskId, "failed", errorCode);
  }

  async succeedTask(taskId: string): Promise<AutomationTaskRunRecord> {
    return this.finishTask(taskId, "succeeded", null);
  }

  async cancelTask(taskId: string): Promise<AutomationTaskRunRecord> {
    return this.finishTask(taskId, "cancelled", null);
  }

  async insertStep(input: {
    taskRunId: string;
    stepId: string;
    sequence: number;
    status?: "succeeded" | "failed";
    errorMessage?: string | null;
  }): Promise<AutomationStepRunRecord> {
    if (
      this.stepRuns.some(
        (step) =>
          step.taskRunId === input.taskRunId &&
          step.sequence === input.sequence,
      )
    )
      throw new Error("duplicate step_run");
    const step: AutomationStepRunRecord = {
      id: randomUUID(),
      taskRunId: input.taskRunId,
      stepId: input.stepId,
      sequence: input.sequence,
      status: input.status ?? "succeeded",
      errorMessage: input.errorMessage ?? null,
    };
    this.stepRuns.push(step);
    return step;
  }

  async listSteps(taskRunId: string): Promise<AutomationStepRunRecord[]> {
    return this.stepRuns
      .filter((step) => step.taskRunId === taskRunId)
      .sort((left, right) => left.sequence - right.sequence);
  }

  async getJob(jobId: string): Promise<AutomationJobRecord | null> {
    return this.jobs.get(jobId) ?? null;
  }

  async listTasks(jobId: string): Promise<AutomationTaskRunRecord[]> {
    return [...this.taskRuns.values()]
      .filter((task) => task.jobId === jobId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async runningLease(
    instanceId: string,
  ): Promise<AutomationTaskRunRecord | null> {
    return (
      [...this.taskRuns.values()].find(
        (task) => task.instanceId === instanceId && task.status === "running",
      ) ?? null
    );
  }

  async queueSnapshot(): Promise<QueueSnapshot> {
    const running = [...this.taskRuns.values()].filter(
      (task) => task.status === "running",
    );
    const hostRunning: Record<string, number> = {};
    for (const task of running)
      hostRunning[task.hostId] = (hostRunning[task.hostId] ?? 0) + 1;
    return {
      depth: [...this.taskRuns.values()].filter(
        (task) => task.status === "queued",
      ).length,
      globalRunning: this.runningJobCount(),
      hostRunning,
    };
  }

  async refreshJob(jobId: string): Promise<AutomationJobRecord> {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`unknown job ${jobId}`);
    const tasks = await this.listTasks(jobId);
    const status = rollup(latestTaskStatuses(tasks));
    const finished =
      status === "queued" || status === "running"
        ? null
        : (job.finishedAt ?? nowIso());
    const next = { ...job, status, finishedAt: finished };
    this.jobs.set(jobId, next);
    return next;
  }

  private finishTask(
    taskId: string,
    status: TaskStatus,
    errorCode: TaskErrorCode | null,
  ): AutomationTaskRunRecord {
    const task = this.taskRuns.get(taskId);
    if (!task) throw new Error(`unknown task ${taskId}`);
    if (terminal(task.status)) return task;
    const next: AutomationTaskRunRecord = {
      ...task,
      status,
      errorCode,
      finishedAt: nowIso(),
    };
    this.taskRuns.set(taskId, next);
    return next;
  }

  private runningOnInstance(instanceId: string): boolean {
    return [...this.taskRuns.values()].some(
      (task) => task.instanceId === instanceId && task.status === "running",
    );
  }

  private runningOnHost(hostId: string): number {
    return [...this.taskRuns.values()].filter(
      (task) => task.hostId === hostId && task.status === "running",
    ).length;
  }

  private runningJobCount(): number {
    return [...this.jobs.values()].filter((job) => job.status === "running")
      .length;
  }
}

export const latestTaskStatuses = (
  tasks: readonly AutomationTaskRunRecord[],
): JobStatus[] => {
  const latest = new Map<string, AutomationTaskRunRecord>();
  for (const task of tasks) {
    const current = latest.get(task.instanceId);
    if (!current || task.attempt > current.attempt)
      latest.set(task.instanceId, task);
  }
  return [...latest.values()].map((task) => task.status);
};

export const rollup = (statuses: readonly JobStatus[]): JobStatus => {
  if (statuses.length === 0) return "queued";
  if (statuses.every((status) => status === "queued")) return "queued";
  if (statuses.some((status) => status === "running")) return "running";
  if (statuses.every((status) => status === "succeeded")) return "succeeded";
  if (statuses.every((status) => status === "cancelled")) return "cancelled";
  if (statuses.every((status) => status === "failed")) return "failed";
  if (statuses.every(terminal)) return "partial";
  return "running";
};
