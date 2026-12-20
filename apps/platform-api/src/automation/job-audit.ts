import type { Sql } from "postgres";

import { jsonbParameter } from "./json-value.js";

import type {
  AutomationJobRecord,
  JobAuditActorType,
  JobAuditContext,
  JobTrigger,
} from "./types.js";

export const JOB_AUDIT_ACTIONS = {
  created: "automation.job.created",
  cancelled: "automation.job.cancelled",
  retryFailed: "automation.job.retry_failed",
  taskRunFinished: "automation.task_run.finished",
} as const;

export type JobAuditResult = "succeeded" | "failed" | "canceled";

/** The process that wrote the event: the API (submit, cancel, retry, schedule
 * fires) or the worker (task execution). */
export type JobAuditSource = "api" | "worker";

export type JobAuditEvent = {
  actorType: JobAuditActorType;
  actorId: string;
  actorLabel: string;
  action: string;
  targetType: "automation_job" | "automation_task_run" | "automation_content";
  targetId: string;
  result: JobAuditResult;
  correlationId: string;
  metadata: Record<string, unknown>;
  /** Overrides the sink's process when an event is recorded on another's behalf. */
  source?: JobAuditSource;
};

export interface JobAuditSink {
  record(event: JobAuditEvent): Promise<void>;
}

export const noopJobAudit: JobAuditSink = {
  async record() {},
};

export class MemoryJobAuditSink implements JobAuditSink {
  readonly events: JobAuditEvent[] = [];

  async record(event: JobAuditEvent): Promise<void> {
    this.events.push(event);
  }
}

export class PostgresJobAuditSink implements JobAuditSink {
  /**
   * Each process builds its own sink, so the source is the process's. It used
   * to default to "worker", which stamped API submissions as worker events.
   */
  constructor(
    private readonly sql: Sql,
    private readonly source: JobAuditSource,
  ) {}

  async record(event: JobAuditEvent): Promise<void> {
    const [audit] = await this.sql<Array<{ id: string }>>`
      INSERT INTO platform_audit_events (
        actor_type, actor_id, actor_label, source, action, target_type, target_id,
        result, request_id, correlation_id, metadata_json
      )
      VALUES (
        ${event.actorType},
        ${event.actorId},
        ${event.actorLabel},
        ${event.source ?? this.source},
        ${event.action},
        ${event.targetType},
        ${event.targetId},
        ${event.result},
        ${event.correlationId},
        ${event.correlationId},
        ${jsonbParameter(this.sql, event.metadata)}::jsonb
      )
      RETURNING id
    `;
    if (!audit) throw new Error("job audit insert returned no row");
    await this.sql`
      INSERT INTO audit_outbox (event_type, aggregate_type, aggregate_id, payload_json)
      VALUES (
        'platform.audit.created',
        'platform_audit_event',
        ${audit.id},
        ${jsonbParameter(this.sql, {
          auditEventId: audit.id,
          correlationId: event.correlationId,
        })}::jsonb
      )
    `;
  }
}

const isTrigger = (value: unknown): value is JobTrigger =>
  value === "manual" ||
  value === "schedule" ||
  value === "event" ||
  value === "api_token";

export const auditContextFromJob = (
  job: AutomationJobRecord,
): JobAuditContext => {
  const raw = job.actionJson.audit;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      actorLabel: job.actorUserId,
      actorType: "user",
      trigger: "manual",
      correlationId: `job_${job.id}`,
    };
  }
  const record = raw as Record<string, unknown>;
  const actorLabel =
    typeof record.actorLabel === "string" && record.actorLabel.length > 0
      ? record.actorLabel
      : job.actorUserId;
  const correlationId =
    typeof record.correlationId === "string" && record.correlationId.length > 0
      ? record.correlationId
      : `job_${job.id}`;
  return {
    actorLabel,
    actorType: record.actorType === "api_token" ? "api_token" : "user",
    trigger: isTrigger(record.trigger) ? record.trigger : "manual",
    correlationId,
  };
};

export const createJobAuditContext = (input: {
  actorUserId: string;
  actorLabel?: string;
  actorType?: JobAuditActorType;
  correlationId?: string;
}): JobAuditContext => ({
  actorLabel: input.actorLabel ?? input.actorUserId,
  actorType: input.actorType ?? "user",
  trigger: input.actorType === "api_token" ? "api_token" : "manual",
  correlationId: input.correlationId ?? `job_${input.actorUserId}`,
});
