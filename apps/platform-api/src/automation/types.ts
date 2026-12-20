import type { BatchAction, ScriptDefinition } from "@redroid/shared";

export type { BatchAction };

export type ScriptJobAction = {
  type: "script.run";
  scriptId: string;
  version: number;
  definition: ScriptDefinition;
};

export type EnqueueAction = BatchAction | ScriptJobAction;

export const isScriptJobAction = (
  action: EnqueueAction,
): action is ScriptJobAction => action.type === "script.run";

export const JOB_STATUSES = [
  "queued",
  "running",
  "partial",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type TaskStatus = JobStatus;

export const TASK_ERROR_CODES = [
  "DEVICE_BUSY",
  "LEASE_TIMEOUT",
  "FORBIDDEN",
  "UNSUPPORTED",
  "TIMEOUT",
  "STEP_FAILED",
] as const;
export type TaskErrorCode = (typeof TASK_ERROR_CODES)[number];

export const HUMAN_AUTOMATION_CHOICES = ["wait", "abort"] as const;
export type HumanAutomationChoice = (typeof HUMAN_AUTOMATION_CHOICES)[number];

export type CapabilityState =
  "supported" | "unsupported" | "disabled" | "unknown" | "stale";

export interface AutomationTarget {
  instanceId: string;
  hostId: string;
}

export const JOB_AUDIT_ACTOR_TYPES = ["user", "api_token"] as const;
export type JobAuditActorType = (typeof JOB_AUDIT_ACTOR_TYPES)[number];

export const JOB_TRIGGERS = [
  "manual",
  "schedule",
  "event",
  "api_token",
] as const;
export type JobTrigger = (typeof JOB_TRIGGERS)[number];

export type JobAuditContext = {
  actorLabel: string;
  actorType: JobAuditActorType;
  trigger: JobTrigger;
  correlationId: string;
};

export type JobMutationActor = {
  actorLabel: string;
  actorType?: JobAuditActorType;
  correlationId: string;
};

export interface EnqueueJobInput {
  actorUserId: string;
  ownerUserId: string;
  targets: readonly AutomationTarget[];
  action: EnqueueAction;
  includeUnknown?: boolean;
  idempotencyKey?: string;
  audit?: JobAuditContext;
}

export interface CreateJobInput {
  actorUserId: string;
  ownerUserId: string;
  actorLabel?: string;
  actorType?: JobAuditActorType;
  correlationId?: string;
  actorPermissions: readonly string[];
  instanceIds: readonly string[];
  action: BatchAction;
  includeUnknown?: boolean;
  idempotencyKey?: string;
  /**
   * Reprobes devices whose gated-capability observation went stale, once,
   * before they are classified. Supplied by the HTTP route (the caller's own
   * identity audits the reprobe); without it stale devices stay unknown.
   */
  reprobeStale?: (instanceIds: string[]) => Promise<void>;
}

export interface CreateScriptJobInput {
  actorUserId: string;
  ownerUserId: string;
  actorLabel?: string;
  actorType?: JobAuditActorType;
  correlationId?: string;
  actorPermissions: readonly string[];
  instanceIds: readonly string[];
  action: ScriptJobAction;
  idempotencyKey?: string;
}

export interface DryRunInput {
  instanceIds: readonly string[];
  action: BatchAction;
  /** Owner check for platform content; absent in callers without a user. */
  actorUserId?: string;
  /**
   * Reprobes devices whose gated-capability observation went stale, once,
   * before they are classified. Supplied by the HTTP route (the caller's own
   * identity audits the reprobe); without it stale devices stay unknown.
   */
  reprobeStale?: (instanceIds: string[]) => Promise<void>;
}

export interface DryRunResult {
  executable: string[];
  inapplicable: Array<{ instanceId: string; reason: string }>;
  unknown: Array<{ instanceId: string; reason: string }>;
}

export interface AutomationCatalog {
  resolve(instanceIds: readonly string[]): Promise<readonly AutomationTarget[]>;
  capability(instanceId: string, capability: string): Promise<CapabilityState>;
}

export interface AutomationJobRecord {
  id: string;
  status: JobStatus;
  actorUserId: string;
  ownerUserId: string;
  actionJson: Record<string, unknown>;
  idempotencyKey: string | null;
  errorCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface AutomationTaskRunRecord {
  id: string;
  jobId: string;
  instanceId: string;
  hostId: string;
  attempt: number;
  status: TaskStatus;
  errorCode: TaskErrorCode | null;
  /** Why it failed, from its last failed step; only filled in job views. */
  errorMessage?: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface AutomationStepRunRecord {
  id: string;
  taskRunId: string;
  stepId: string;
  sequence: number;
  status: TaskStatus;
  errorMessage: string | null;
}

export interface AutomationLimits {
  maxConcurrentJobs: number;
  maxDevicesPerHost: number;
}

export interface QueueSnapshot {
  depth: number;
  globalRunning: number;
  hostRunning: Record<string, number>;
}

export interface JobScriptRef {
  id: string;
  version: number;
  /** Filled by the API from the script registry; the engine cannot see it. */
  name: string | null;
}

export type JobTaskCounts = Record<
  "queued" | "running" | "succeeded" | "failed" | "cancelled",
  number
>;

export interface JobView {
  id: string;
  status: JobStatus;
  actorUserId: string;
  ownerUserId: string;
  action: BatchAction | null;
  script: JobScriptRef | null;
  createdAt: string;
  finishedAt: string | null;
  taskRuns: AutomationTaskRunRecord[];
  queue: QueueSnapshot;
}

export interface JobSummary {
  id: string;
  status: JobStatus;
  action: BatchAction | null;
  script: JobScriptRef | null;
  actorUserId: string;
  createdAt: string;
  finishedAt: string | null;
  taskCount: number;
  taskCounts: JobTaskCounts;
}

export interface AutomationLease {
  jobId: string;
  taskRunId: string;
  instanceId: string;
}

export interface AutomationConflictPort {
  inspect(instanceId: string): Promise<AutomationLease | null>;
  abort(instanceId: string, actorUserId: string): Promise<void>;
}

export type OccupancyQuery = {
  excludeControlSessionId?: string;
};

export interface OccupancyPort {
  isHumanHolding(
    instanceId: string,
    options?: OccupancyQuery,
  ): Promise<boolean>;
}

export interface StepExecutor {
  execute(task: AutomationTaskRunRecord): Promise<void>;
}

export const RETRYABLE_ERROR_CODES: ReadonlySet<TaskErrorCode> = new Set([
  "DEVICE_BUSY",
  "LEASE_TIMEOUT",
  "TIMEOUT",
  "STEP_FAILED",
]);
