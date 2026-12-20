import {
  PERMISSIONS,
  batchActionSchema,
  type BatchAction,
} from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import {
  capabilityForAction,
  classifyCapability,
  permissionForAction,
} from "./actions.js";
import {
  actionFromJson,
  jobFingerprint,
  scriptJobFromJson,
  scriptRefFromJson,
  taskCountsOf,
  type AutomationStore,
} from "./store.js";
import {
  JOB_AUDIT_ACTIONS,
  auditContextFromJob,
  createJobAuditContext,
  noopJobAudit,
  type JobAuditResult,
  type JobAuditSink,
} from "./job-audit.js";
import type {
  AutomationCatalog,
  AutomationConflictPort,
  AutomationJobRecord,
  AutomationLease,
  AutomationLimits,
  AutomationTaskRunRecord,
  CapabilityState,
  CreateJobInput,
  CreateScriptJobInput,
  DryRunInput,
  DryRunResult,
  EnqueueJobInput,
  HumanAutomationChoice,
  JobMutationActor,
  JobSummary,
  JobView,
  OccupancyPort,
  StepExecutor,
  TaskErrorCode,
} from "./types.js";
import { TASK_ERROR_CODES } from "./types.js";

export const DEFAULT_AUTOMATION_LIMITS: AutomationLimits = {
  maxConcurrentJobs: 8,
  maxDevicesPerHost: 2,
};

const defaultExecutor: StepExecutor = {
  async execute() {},
};

export const defaultAutomationCatalog: AutomationCatalog = {
  async resolve(instanceIds) {
    return instanceIds.map((instanceId) => ({
      instanceId,
      hostId: "local",
    }));
  },
  async capability() {
    return "supported";
  },
};

export interface JobContentCheck {
  isPlatformContent(id: string): Promise<boolean>;
  require(id: string, ownerUserId?: string): Promise<unknown>;
}

const parseAction = (action: BatchAction): BatchAction => {
  const parsed = batchActionSchema.safeParse(action);
  if (!parsed.success)
    throw new PlatformError("VALIDATION_FAILED", "作业动作无效", 400);
  return parsed.data;
};

const taskErrorCode = (error: unknown): TaskErrorCode => {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (
      typeof code === "string" &&
      (TASK_ERROR_CODES as readonly string[]).includes(code)
    )
      return code as TaskErrorCode;
  }
  return "STEP_FAILED";
};

export class AutomationEngine implements AutomationConflictPort {
  private readonly limits: AutomationLimits;
  private readonly executor: StepExecutor;
  private readonly catalog: AutomationCatalog;
  private readonly onJobSettled?: (job: AutomationJobRecord) => Promise<void>;
  private readonly audit: JobAuditSink;

  constructor(
    private readonly store: AutomationStore,
    private readonly occupancy: OccupancyPort,
    limits: AutomationLimits = DEFAULT_AUTOMATION_LIMITS,
    executor: StepExecutor = defaultExecutor,
    catalog: AutomationCatalog = defaultAutomationCatalog,
    onJobSettled?: (job: AutomationJobRecord) => Promise<void>,
    audit: JobAuditSink = noopJobAudit,
    private readonly contents?: JobContentCheck,
  ) {
    this.limits = limits ?? DEFAULT_AUTOMATION_LIMITS;
    this.executor = executor ?? defaultExecutor;
    this.catalog = catalog ?? defaultAutomationCatalog;
    this.onJobSettled = onJobSettled;
    this.audit = audit;
  }

  async enqueue(input: EnqueueJobInput) {
    return this.store.enqueue(input);
  }

  /**
   * Platform content must exist, be unexpired and belong to the submitter.
   * Content stored on the bridge by a workspace is bound to the one device it
   * was uploaded from, so it can only ever serve a single-target job.
   */
  private async checkContent(
    action: BatchAction,
    instanceIds: readonly string[],
    actorUserId?: string,
  ) {
    if (!("contentId" in action) || !this.contents) return;
    if (await this.contents.isPlatformContent(action.contentId)) {
      await this.contents.require(action.contentId, actorUserId);
      return;
    }
    if (instanceIds.length > 1)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "工作台上传的内容只能用于上传它的那台设备；批量作业请先上传到自动化内容",
        400,
        false,
        { contentId: action.contentId },
      );
  }

  async dryRun(input: DryRunInput): Promise<DryRunResult> {
    const action = parseAction(input.action);
    await this.checkContent(action, input.instanceIds, input.actorUserId);
    const targets = await this.catalog.resolve(input.instanceIds);
    const found = new Set(targets.map((target) => target.instanceId));
    const missing = input.instanceIds.filter((id) => !found.has(id));
    if (missing.length > 0)
      throw new PlatformError(
        "INSTANCE_NOT_FOUND",
        `找不到实例 ${missing[0]}`,
        404,
      );
    const capability = capabilityForAction(action);
    const states = new Map<string, CapabilityState>();
    for (const target of targets)
      states.set(
        target.instanceId,
        await this.catalog.capability(target.instanceId, capability),
      );
    const stale = [...states].filter(([, state]) => state === "stale");
    if (stale.length > 0 && input.reprobeStale) {
      await input.reprobeStale(stale.map(([instanceId]) => instanceId));
      for (const [instanceId] of stale)
        states.set(
          instanceId,
          await this.catalog.capability(instanceId, capability),
        );
    }
    const result: DryRunResult = {
      executable: [],
      inapplicable: [],
      unknown: [],
    };
    for (const target of targets) {
      const state = states.get(target.instanceId) ?? "unknown";
      const bucket = classifyCapability(state);
      if (bucket === "executable") result.executable.push(target.instanceId);
      else if (bucket === "inapplicable")
        result.inapplicable.push({
          instanceId: target.instanceId,
          reason: state,
        });
      else
        result.unknown.push({ instanceId: target.instanceId, reason: state });
    }
    return result;
  }

  async createJob(input: CreateJobInput) {
    const action = parseAction(input.action);
    if (!input.actorPermissions.includes(PERMISSIONS.AUTOMATION_JOB_RUN))
      throw new PlatformError("PERMISSION_DENIED", "没有提交作业的权限", 403);
    if (!input.actorPermissions.includes(permissionForAction(action)))
      throw new PlatformError("PERMISSION_DENIED", "没有执行该动作的权限", 403);
    const includeUnknown = input.includeUnknown ?? false;
    const preview = await this.dryRun({
      instanceIds: input.instanceIds,
      action,
      actorUserId: input.actorUserId,
      reprobeStale: input.reprobeStale,
    });
    const selected = new Set([
      ...preview.executable,
      ...(includeUnknown ? preview.unknown.map((item) => item.instanceId) : []),
      ...preview.inapplicable.map((item) => item.instanceId),
    ]);
    if (selected.size === 0)
      throw new PlatformError("VALIDATION_FAILED", "没有可纳入作业的设备", 400);
    const fingerprint = jobFingerprint(action, [...selected], includeUnknown);
    if (input.idempotencyKey) {
      const existing = await this.store.findByIdempotency(
        input.actorUserId,
        input.idempotencyKey,
      );
      if (existing) {
        if (existing.actionJson.fingerprint !== fingerprint)
          throw new PlatformError(
            "IDEMPOTENCY_CONFLICT",
            "该幂等键已用于不同请求",
            409,
          );
        return existing;
      }
    }
    const resolved = await this.catalog.resolve([...selected]);
    const audit = createJobAuditContext(input);
    const job = await this.store.enqueue({
      actorUserId: input.actorUserId,
      ownerUserId: input.ownerUserId,
      targets: resolved,
      action,
      includeUnknown,
      idempotencyKey: input.idempotencyKey,
      audit,
    });
    await this.audit.record({
      actorType: audit.actorType,
      actorId: input.actorUserId,
      actorLabel: audit.actorLabel,
      action: JOB_AUDIT_ACTIONS.created,
      targetType: "automation_job",
      targetId: job.id,
      result: "succeeded",
      correlationId: audit.correlationId,
      metadata: {
        ownerUserId: input.ownerUserId,
        trigger: audit.trigger,
        actionType: action.type,
        instanceIds: resolved.map((target) => target.instanceId),
      },
    });
    const tasks = await this.store.listTasks(job.id);
    const inapplicable = new Set(
      preview.inapplicable.map((item) => item.instanceId),
    );
    for (const task of tasks) {
      if (inapplicable.has(task.instanceId)) {
        const failed = await this.store.failTask(task.id, "UNSUPPORTED");
        await this.recordTaskTerminal(failed);
      }
    }
    return this.refreshJob(job.id);
  }

  async createScriptJob(input: CreateScriptJobInput) {
    if (!input.actorPermissions.includes(PERMISSIONS.AUTOMATION_JOB_RUN))
      throw new PlatformError("PERMISSION_DENIED", "没有提交作业的权限", 403);
    if (input.instanceIds.length === 0)
      throw new PlatformError("VALIDATION_FAILED", "没有可纳入作业的设备", 400);
    const fingerprint = jobFingerprint(
      input.action,
      [...input.instanceIds],
      false,
    );
    if (input.idempotencyKey) {
      const existing = await this.store.findByIdempotency(
        input.actorUserId,
        input.idempotencyKey,
      );
      if (existing) {
        if (existing.actionJson.fingerprint !== fingerprint)
          throw new PlatformError(
            "IDEMPOTENCY_CONFLICT",
            "该幂等键已用于不同请求",
            409,
          );
        return existing;
      }
    }
    const resolved = await this.catalog.resolve([...input.instanceIds]);
    if (resolved.length === 0)
      throw new PlatformError("VALIDATION_FAILED", "没有可纳入作业的设备", 400);
    const audit = createJobAuditContext(input);
    const job = await this.store.enqueue({
      actorUserId: input.actorUserId,
      ownerUserId: input.ownerUserId,
      targets: resolved,
      action: input.action,
      idempotencyKey: input.idempotencyKey,
      audit,
    });
    await this.audit.record({
      actorType: audit.actorType,
      actorId: input.actorUserId,
      actorLabel: audit.actorLabel,
      action: JOB_AUDIT_ACTIONS.created,
      targetType: "automation_job",
      targetId: job.id,
      result: "succeeded",
      correlationId: audit.correlationId,
      metadata: {
        ownerUserId: input.ownerUserId,
        trigger: audit.trigger,
        actionType: input.action.type,
        scriptId: input.action.scriptId,
        instanceIds: resolved.map((target) => target.instanceId),
      },
    });
    return job;
  }

  async retryFailed(
    jobId: string,
    actorUserId: string,
    actor?: JobMutationActor,
  ) {
    const job = await this.store.getJob(jobId);
    if (!job) throw new PlatformError("VALIDATION_FAILED", "作业不存在", 404);
    const created = await this.store.retryFailed(jobId);
    if (created.length === 0)
      throw new PlatformError("VALIDATION_FAILED", "没有可重跑的失败设备", 400);
    const context = mutationActor(actorUserId, actor, jobId);
    await this.audit.record({
      actorType: context.actorType,
      actorId: actorUserId,
      actorLabel: context.actorLabel,
      action: JOB_AUDIT_ACTIONS.retryFailed,
      targetType: "automation_job",
      targetId: jobId,
      result: "succeeded",
      correlationId: context.correlationId,
      metadata: {
        ownerUserId: job.ownerUserId,
        trigger: auditContextFromJob(job).trigger,
        retriedInstanceIds: created.map((task) => task.instanceId),
        retriedTaskRunIds: created.map((task) => task.id),
      },
    });
    return this.refreshJob(jobId);
  }

  async listJobs(): Promise<JobSummary[]> {
    const jobs = await this.store.listJobs();
    return Promise.all(
      jobs.map(async (job) => {
        const tasks = await this.store.listTasks(job.id);
        return {
          id: job.id,
          status: job.status,
          action: actionFromJson(job.actionJson),
          script: scriptRefFromJson(job.actionJson),
          actorUserId: job.actorUserId,
          createdAt: job.createdAt,
          finishedAt: job.finishedAt,
          taskCount: tasks.length,
          taskCounts: taskCountsOf(tasks),
        };
      }),
    );
  }

  async tick(): Promise<number> {
    const task = await this.store.claim(this.limits);
    if (!task) return 0;
    if (await this.occupancy.isHumanHolding(task.instanceId)) {
      const failed = await this.store.failTask(task.id, "DEVICE_BUSY");
      await this.recordTaskTerminal(failed);
      await this.refreshJob(task.jobId);
      return 1;
    }
    const latest = await this.store.runningLease(task.instanceId);
    if (!latest || latest.id !== task.id) {
      await this.refreshJob(task.jobId);
      return 1;
    }
    try {
      await this.executor.execute(task);
      const cancelled = await this.store.runningLease(task.instanceId);
      if (!cancelled || cancelled.id !== task.id) {
        await this.refreshJob(task.jobId);
        return 1;
      }
      const job = await this.store.getJob(task.jobId);
      const action = job ? actionFromJson(job.actionJson) : null;
      const script = job ? scriptJobFromJson(job.actionJson) : null;
      await this.store.insertStep({
        taskRunId: task.id,
        stepId: action?.type ?? script?.type ?? "lease",
        sequence: 1,
      });
      const succeeded = await this.store.succeedTask(task.id);
      await this.recordTaskTerminal(succeeded);
    } catch (error) {
      const code = taskErrorCode(error);
      await this.recordFailedStep(task, error);
      const failed = await this.store.failTask(task.id, code);
      await this.recordTaskTerminal(failed, {
        failedStepId: failedStepIdOf(error),
      });
      await this.refreshJob(task.jobId);
      if (code !== "STEP_FAILED") return 1;
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code: unknown }).code === "STEP_FAILED"
      )
        return 1;
      throw error;
    }
    await this.refreshJob(task.jobId);
    return 1;
  }

  async inspect(instanceId: string): Promise<AutomationLease | null> {
    const lease = await this.store.runningLease(instanceId);
    if (!lease) return null;
    return {
      jobId: lease.jobId,
      taskRunId: lease.id,
      instanceId: lease.instanceId,
    };
  }

  async abort(
    instanceId: string,
    actorUserId: string,
    actor?: JobMutationActor,
  ): Promise<void> {
    const lease = await this.store.runningLease(instanceId);
    if (!lease) return;
    await this.cancelTaskAndJob(
      lease,
      mutationActor(actorUserId, actor, lease.jobId),
    );
  }

  async cancelJob(
    jobId: string,
    actorUserId: string,
    actor?: JobMutationActor,
  ): Promise<void> {
    const job = await this.store.getJob(jobId);
    if (!job) throw new PlatformError("VALIDATION_FAILED", "作业不存在", 404);
    const context = mutationActor(actorUserId, actor, jobId);
    const tasks = await this.store.listTasks(jobId);
    let cancelled = 0;
    for (const task of tasks) {
      if (task.status !== "queued" && task.status !== "running") continue;
      const finished = await this.store.cancelTask(task.id);
      await this.recordTaskTerminal(finished, { actor: context });
      cancelled += 1;
    }
    if (cancelled > 0) {
      await this.audit.record({
        actorType: context.actorType,
        actorId: actorUserId,
        actorLabel: context.actorLabel,
        action: JOB_AUDIT_ACTIONS.cancelled,
        targetType: "automation_job",
        targetId: jobId,
        result: "canceled",
        correlationId: context.correlationId,
        metadata: {
          ownerUserId: job.ownerUserId,
          trigger: auditContextFromJob(job).trigger,
          cancelledTaskCount: cancelled,
        },
      });
    }
    await this.refreshJob(jobId);
  }

  /**
   * Keeps the reason a task failed. Only the error code used to reach the
   * task row, so a job showed STEP_FAILED with nothing to say why (on LAN, an
   * APK built for API 34 refused by an API 33 device). Recording it must not
   * replace the original failure, so its own error is swallowed.
   */
  private async recordFailedStep(
    task: AutomationTaskRunRecord,
    error: unknown,
  ) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      const job = await this.store.getJob(task.jobId);
      const action = job ? actionFromJson(job.actionJson) : null;
      const script = job ? scriptJobFromJson(job.actionJson) : null;
      const existing = await this.store.listSteps(task.id);
      await this.store.insertStep({
        taskRunId: task.id,
        stepId:
          failedStepIdOf(error) ?? action?.type ?? script?.type ?? "lease",
        sequence: existing.length + 1,
        status: "failed",
        errorMessage: message.slice(0, 2000),
      });
    } catch {
      /* the task still fails with its own code */
    }
  }

  async getJob(jobId: string): Promise<JobView> {
    const job = await this.store.getJob(jobId);
    if (!job) throw new PlatformError("VALIDATION_FAILED", "作业不存在", 404);
    const taskRuns = await Promise.all(
      (await this.store.listTasks(jobId)).map(async (task) => {
        if (task.status !== "failed") return { ...task, errorMessage: null };
        const steps = await this.store.listSteps(task.id);
        const failedStep = [...steps]
          .reverse()
          .find((step) => step.status === "failed");
        return { ...task, errorMessage: failedStep?.errorMessage ?? null };
      }),
    );
    return {
      id: job.id,
      status: job.status,
      actorUserId: job.actorUserId,
      ownerUserId: job.ownerUserId,
      action: actionFromJson(job.actionJson),
      script: scriptRefFromJson(job.actionJson),
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
      taskRuns,
      queue: await this.store.queueSnapshot(),
    };
  }

  async resolveHumanAcquire(
    instanceId: string,
    choice: HumanAutomationChoice | undefined,
    actorUserId: string,
  ): Promise<void> {
    const lease = await this.inspect(instanceId);
    if (!lease) return;
    if (choice === "abort") {
      await this.abort(instanceId, actorUserId);
      return;
    }
    throw new PlatformError(
      "AUTOMATION_JOB_ACTIVE",
      "实例正被自动化作业占用",
      409,
      false,
      {
        jobId: lease.jobId,
        taskRunId: lease.taskRunId,
        instanceId,
        choices: ["wait", "abort"],
        selected: choice ?? null,
      },
    );
  }

  private async cancelTaskAndJob(
    task: AutomationTaskRunRecord,
    actor: ReturnType<typeof mutationActor>,
  ) {
    const cancelled = await this.store.cancelTask(task.id);
    await this.recordTaskTerminal(cancelled, { actor });
    const siblings = await this.store.listTasks(task.jobId);
    let cancelledCount = 1;
    for (const sibling of siblings) {
      if (sibling.id !== task.id && sibling.status === "queued") {
        const finished = await this.store.cancelTask(sibling.id);
        await this.recordTaskTerminal(finished, { actor });
        cancelledCount += 1;
      }
    }
    const job = await this.store.getJob(task.jobId);
    if (job) {
      await this.audit.record({
        actorType: actor.actorType,
        actorId: actor.actorId,
        actorLabel: actor.actorLabel,
        action: JOB_AUDIT_ACTIONS.cancelled,
        targetType: "automation_job",
        targetId: job.id,
        result: "canceled",
        correlationId: actor.correlationId,
        metadata: {
          ownerUserId: job.ownerUserId,
          trigger: auditContextFromJob(job).trigger,
          cancelledTaskCount: cancelledCount,
        },
      });
    }
    await this.refreshJob(task.jobId);
  }

  private async recordTaskTerminal(
    task: AutomationTaskRunRecord,
    options?: {
      failedStepId?: string | null;
      actor?: ReturnType<typeof mutationActor>;
    },
  ): Promise<void> {
    if (
      task.status !== "succeeded" &&
      task.status !== "failed" &&
      task.status !== "cancelled"
    )
      return;
    const job = await this.store.getJob(task.jobId);
    if (!job) return;
    const stored = auditContextFromJob(job);
    const actor = options?.actor ?? {
      actorId: job.actorUserId,
      actorLabel: stored.actorLabel,
      actorType: stored.actorType,
      correlationId: stored.correlationId,
    };
    const steps = await this.store.listSteps(task.id);
    const failedStepId =
      options?.failedStepId ??
      steps.find((step) => step.status === "failed")?.stepId ??
      null;
    await this.audit.record({
      actorType: actor.actorType,
      actorId: actor.actorId,
      actorLabel: actor.actorLabel,
      action: JOB_AUDIT_ACTIONS.taskRunFinished,
      targetType: "automation_task_run",
      targetId: task.id,
      result: taskRunResult(task.status),
      correlationId: actor.correlationId,
      metadata: {
        jobId: job.id,
        instanceId: task.instanceId,
        attempt: task.attempt,
        status: task.status,
        stepCount: steps.length,
        failedStepId,
        errorCode: task.errorCode,
        trigger: stored.trigger,
        executor: "system",
      },
    });
  }

  private async refreshJob(jobId: string) {
    const job = await this.store.refreshJob(jobId);
    if (
      job.status === "succeeded" ||
      job.status === "failed" ||
      job.status === "cancelled" ||
      job.status === "partial"
    )
      await this.onJobSettled?.(job);
    return job;
  }
}

const mutationActor = (
  actorUserId: string,
  actor: JobMutationActor | undefined,
  jobId: string,
) => ({
  actorId: actorUserId,
  actorLabel: actor?.actorLabel ?? actorUserId,
  actorType: actor?.actorType ?? ("user" as const),
  correlationId: actor?.correlationId ?? `job_${jobId}`,
});

const taskRunResult = (
  status: "succeeded" | "failed" | "cancelled",
): JobAuditResult => {
  if (status === "failed") return "failed";
  if (status === "cancelled") return "canceled";
  return "succeeded";
};

const failedStepIdOf = (error: unknown): string | null => {
  if (!error || typeof error !== "object" || !("stepId" in error)) return null;
  return typeof error.stepId === "string" ? error.stepId : null;
};
