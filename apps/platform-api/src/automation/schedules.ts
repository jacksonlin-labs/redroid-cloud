import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import {
  PERMISSIONS,
  scriptRequiresShellPermission,
  type AutomationInstanceReadyRun,
  type AutomationSchedule,
  type ScriptDefinition,
} from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import { toJsonValue, jsonbParameter } from "./json-value.js";
import { assertIanaTimeZone, nextCronUtc, parseFiveFieldCron } from "./cron.js";
import {
  JOB_AUDIT_ACTIONS,
  noopJobAudit,
  type JobAuditSink,
} from "./job-audit.js";
import type { ScriptRegistry } from "./scripts.js";
import type { AutomationStore } from "./store.js";
import type { AutomationTarget, JobStatus } from "./types.js";
import { isoTimestampOrNull } from "./timestamps.js";
import { auditContext, type ConfigAuditContext } from "./config-audit.js";
import type { JobAuditSource } from "./job-audit.js";

export type ScheduleTrigger = "cron" | "instance.ready";
export type ScheduleStatus = "active" | "suspended";

export type ScheduleRecord = {
  id: string;
  scriptId: string;
  scriptVersionId: string | null;
  trigger: ScheduleTrigger;
  cron: string;
  timeZone: string;
  instanceIds: string[];
  ownerUserId: string;
  status: ScheduleStatus;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ScheduleOwner = {
  id: string;
  username: string;
  status: string;
  permissions: readonly string[];
};

export interface ScheduleOwnerDirectory {
  getOwner(userId: string): Promise<ScheduleOwner | null>;
}

export type ScheduleAuditEvent = {
  actorId: string;
  actorLabel: string;
  action: string;
  targetId: string;
  correlationId: string;
  metadata: Record<string, unknown>;
};

export interface ScheduleAuditSink {
  record(event: ScheduleAuditEvent): Promise<void>;
}

export interface InstanceReadyRunStore {
  insert(input: {
    instanceId: string;
    scheduleId: string;
    jobId: string;
  }): Promise<boolean>;
  has(instanceId: string, scheduleId: string): Promise<boolean>;
  /**
   * Records instances the Controller lists that were not seen before. The
   * first batch ever recorded counts as pre-existing (seen at -infinity).
   */
  markSeen(instanceIds: readonly string[], now: Date): Promise<void>;
  /** Whether the instance first appeared after `since`. */
  seenAfter(instanceId: string, since: string): Promise<boolean>;
  get(instanceId: string): Promise<{
    instanceId: string;
    scheduleId: string;
    jobId: string;
    createdAt: string;
  } | null>;
}

export interface AutomationScheduleStore {
  insert(record: ScheduleRecord): Promise<ScheduleRecord>;
  list(): Promise<ScheduleRecord[]>;
  get(id: string): Promise<ScheduleRecord | null>;
  delete(id: string): Promise<boolean>;
  listDueCron(now: Date): Promise<ScheduleRecord[]>;
  listInstanceReady(): Promise<ScheduleRecord[]>;
  updateAfterFire(
    id: string,
    nextRunAt: string | null,
    now: Date,
  ): Promise<void>;
  suspend(id: string, now: Date): Promise<ScheduleRecord | null>;
}

const iso = isoTimestampOrNull;

const EVENT_CRON = "-";

export class MemoryScheduleOwnerDirectory implements ScheduleOwnerDirectory {
  constructor(private readonly owners = new Map<string, ScheduleOwner>()) {}

  set(owner: ScheduleOwner): void {
    this.owners.set(owner.id, owner);
  }

  async getOwner(userId: string): Promise<ScheduleOwner | null> {
    return this.owners.get(userId) ?? null;
  }
}

export class MemoryScheduleAuditSink implements ScheduleAuditSink {
  readonly events: ScheduleAuditEvent[] = [];

  async record(event: ScheduleAuditEvent): Promise<void> {
    this.events.push(event);
  }
}

export class MemoryInstanceReadyRunStore implements InstanceReadyRunStore {
  readonly runs = new Map<
    string,
    { instanceId: string; scheduleId: string; jobId: string; createdAt: string }
  >();
  /** First-seen time per instance; null marks a pre-existing one. */
  readonly seen = new Map<string, string | null>();

  async markSeen(instanceIds: readonly string[], now: Date): Promise<void> {
    const baseline = this.seen.size === 0;
    for (const id of instanceIds)
      if (!this.seen.has(id))
        this.seen.set(id, baseline ? null : now.toISOString());
  }

  async seenAfter(instanceId: string, since: string): Promise<boolean> {
    const at = this.seen.get(instanceId);
    return (
      at !== undefined && at !== null && Date.parse(at) > Date.parse(since)
    );
  }

  async insert(input: {
    instanceId: string;
    scheduleId: string;
    jobId: string;
  }): Promise<boolean> {
    const key = `${input.instanceId}:${input.scheduleId}`;
    if (this.runs.has(key)) return false;
    this.runs.set(key, {
      ...input,
      createdAt: new Date().toISOString(),
    });
    return true;
  }

  async has(instanceId: string, scheduleId: string): Promise<boolean> {
    return this.runs.has(`${instanceId}:${scheduleId}`);
  }

  async get(instanceId: string): Promise<{
    instanceId: string;
    scheduleId: string;
    jobId: string;
    createdAt: string;
  } | null> {
    const match = [...this.runs.values()].find(
      (run) => run.instanceId === instanceId,
    );
    return match ?? null;
  }
}

export class MemoryAutomationScheduleStore implements AutomationScheduleStore {
  readonly records = new Map<string, ScheduleRecord>();

  async insert(record: ScheduleRecord): Promise<ScheduleRecord> {
    this.records.set(record.id, record);
    return record;
  }

  async list(): Promise<ScheduleRecord[]> {
    return [...this.records.values()].sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt),
    );
  }

  async get(id: string): Promise<ScheduleRecord | null> {
    return this.records.get(id) ?? null;
  }

  async delete(id: string): Promise<boolean> {
    return this.records.delete(id);
  }

  async listDueCron(now: Date): Promise<ScheduleRecord[]> {
    const cutoff = now.toISOString();
    return [...this.records.values()].filter(
      (record) =>
        record.status === "active" &&
        record.trigger === "cron" &&
        record.nextRunAt !== null &&
        record.nextRunAt <= cutoff,
    );
  }

  async listInstanceReady(): Promise<ScheduleRecord[]> {
    return [...this.records.values()].filter(
      (record) =>
        record.status === "active" && record.trigger === "instance.ready",
    );
  }

  async updateAfterFire(
    id: string,
    nextRunAt: string | null,
    now: Date,
  ): Promise<void> {
    const record = this.records.get(id);
    if (!record) return;
    this.records.set(id, {
      ...record,
      nextRunAt,
      updatedAt: now.toISOString(),
    });
  }

  async suspend(id: string, now: Date): Promise<ScheduleRecord | null> {
    const record = this.records.get(id);
    if (!record) return null;
    const next = {
      ...record,
      status: "suspended" as const,
      updatedAt: now.toISOString(),
    };
    this.records.set(id, next);
    return next;
  }
}

type ScheduleRow = {
  id: string;
  script_id: string;
  script_version_id: string | null;
  trigger_type: string;
  cron: string;
  time_zone: string;
  instance_ids_json: unknown;
  owner_user_id: string;
  status: ScheduleStatus;
  next_run_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const instanceIdsFrom = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
};

const recordFrom = (row: ScheduleRow): ScheduleRecord => ({
  id: row.id,
  scriptId: row.script_id,
  scriptVersionId: row.script_version_id,
  trigger: (() => {
    if (row.trigger_type === "cron" || row.trigger_type === "instance.ready")
      return row.trigger_type;
    throw new Error(`未知的计划触发器 ${row.trigger_type}`);
  })(),
  cron: row.cron,
  timeZone: row.time_zone,
  instanceIds: instanceIdsFrom(row.instance_ids_json),
  ownerUserId: row.owner_user_id,
  status: row.status,
  nextRunAt: iso(row.next_run_at),
  createdAt: iso(row.created_at) ?? "",
  updatedAt: iso(row.updated_at) ?? "",
});

export class PostgresAutomationScheduleStore implements AutomationScheduleStore {
  constructor(private readonly sql: Sql) {}

  async insert(record: ScheduleRecord): Promise<ScheduleRecord> {
    const [row] = await this.sql<ScheduleRow[]>`
      INSERT INTO automation_schedules (
        id, script_id, script_version_id, trigger_type, cron, time_zone,
        instance_ids_json, owner_user_id, status, next_run_at, created_at, updated_at
      )
      VALUES (
        ${record.id},
        ${record.scriptId},
        ${record.scriptVersionId},
        ${record.trigger},
        ${record.cron},
        ${record.timeZone},
        ${jsonbParameter(this.sql, record.instanceIds)}::jsonb,
        ${record.ownerUserId},
        ${record.status},
        ${record.nextRunAt}::timestamptz,
        ${record.createdAt}::timestamptz,
        ${record.updatedAt}::timestamptz
      )
      RETURNING id, script_id, script_version_id, trigger_type, cron, time_zone,
        instance_ids_json, owner_user_id, status, next_run_at, created_at, updated_at
    `;
    if (!row) throw new Error("automation schedule insert returned no row");
    return recordFrom(row);
  }

  async list(): Promise<ScheduleRecord[]> {
    const rows = await this.sql<ScheduleRow[]>`
      SELECT id, script_id, script_version_id, trigger_type, cron, time_zone,
        instance_ids_json, owner_user_id, status, next_run_at, created_at, updated_at
      FROM automation_schedules
      ORDER BY created_at DESC, id DESC
    `;
    return rows.map(recordFrom);
  }

  async get(id: string): Promise<ScheduleRecord | null> {
    const [row] = await this.sql<ScheduleRow[]>`
      SELECT id, script_id, script_version_id, trigger_type, cron, time_zone,
        instance_ids_json, owner_user_id, status, next_run_at, created_at, updated_at
      FROM automation_schedules
      WHERE id = ${id}
    `;
    return row ? recordFrom(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.sql`
      DELETE FROM automation_schedules WHERE id = ${id} RETURNING id
    `;
    return rows.length > 0;
  }

  async listDueCron(now: Date): Promise<ScheduleRecord[]> {
    const rows = await this.sql<ScheduleRow[]>`
      SELECT id, script_id, script_version_id, trigger_type, cron, time_zone,
        instance_ids_json, owner_user_id, status, next_run_at, created_at, updated_at
      FROM automation_schedules
      WHERE status = 'active'
        AND trigger_type = 'cron'
        AND next_run_at IS NOT NULL
        AND next_run_at <= ${now.toISOString()}::timestamptz
      ORDER BY next_run_at ASC, id ASC
    `;
    return rows.map(recordFrom);
  }

  async listInstanceReady(): Promise<ScheduleRecord[]> {
    const rows = await this.sql<ScheduleRow[]>`
      SELECT id, script_id, script_version_id, trigger_type, cron, time_zone,
        instance_ids_json, owner_user_id, status, next_run_at, created_at, updated_at
      FROM automation_schedules
      WHERE status = 'active' AND trigger_type = 'instance.ready'
    `;
    return rows.map(recordFrom);
  }

  async updateAfterFire(
    id: string,
    nextRunAt: string | null,
    now: Date,
  ): Promise<void> {
    await this.sql`
      UPDATE automation_schedules
      SET next_run_at = ${nextRunAt}::timestamptz, updated_at = ${now.toISOString()}::timestamptz
      WHERE id = ${id}
    `;
  }

  async suspend(id: string, now: Date): Promise<ScheduleRecord | null> {
    const [row] = await this.sql<ScheduleRow[]>`
      UPDATE automation_schedules
      SET status = 'suspended', updated_at = ${now.toISOString()}::timestamptz
      WHERE id = ${id}
      RETURNING id, script_id, script_version_id, trigger_type, cron, time_zone,
        instance_ids_json, owner_user_id, status, next_run_at, created_at, updated_at
    `;
    return row ? recordFrom(row) : null;
  }
}

export class PostgresScheduleOwnerDirectory implements ScheduleOwnerDirectory {
  constructor(private readonly sql: Sql) {}

  async getOwner(userId: string): Promise<ScheduleOwner | null> {
    const [user] = await this.sql<
      Array<{ id: string; username: string; status: string }>
    >`
      SELECT id, username, status FROM users WHERE id = ${userId}
    `;
    if (!user) return null;
    const permissionRows = await this.sql<Array<{ code: string }>>`
      SELECT DISTINCT p.code
      FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id AND r.status = 'active'
      JOIN role_permissions rp ON rp.role_id = r.id
      JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = ${userId}
    `;
    return {
      id: user.id,
      username: user.username,
      status: user.status,
      permissions: permissionRows.map((row) => row.code),
    };
  }
}

export class PostgresScheduleAuditSink implements ScheduleAuditSink {
  /** The process writing: "api" for requests and fires, "worker" for execution. */
  constructor(
    private readonly sql: Sql,
    private readonly source: JobAuditSource,
  ) {}

  async record(event: ScheduleAuditEvent): Promise<void> {
    const [audit] = await this.sql<Array<{ id: string }>>`
      INSERT INTO platform_audit_events (
        actor_type, actor_id, actor_label, source, action, target_type, target_id,
        result, request_id, correlation_id, metadata_json
      )
      VALUES (
        'user',
        ${event.actorId},
        ${event.actorLabel},
        ${this.source},
        ${event.action},
        'automation_schedule',
        ${event.targetId},
        'succeeded',
        ${event.correlationId},
        ${event.correlationId},
        ${jsonbParameter(this.sql, event.metadata)}::jsonb
      )
      RETURNING id
    `;
    if (!audit) throw new Error("schedule audit insert returned no row");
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

export class PostgresInstanceReadyRunStore implements InstanceReadyRunStore {
  constructor(private readonly sql: Sql) {}

  async insert(input: {
    instanceId: string;
    scheduleId: string;
    jobId: string;
  }): Promise<boolean> {
    const rows = await this.sql`
      INSERT INTO automation_instance_ready_runs (instance_id, schedule_id, job_id)
      VALUES (${input.instanceId}, ${input.scheduleId}, ${input.jobId})
      ON CONFLICT (instance_id, schedule_id) DO NOTHING
      RETURNING instance_id
    `;
    return rows.length > 0;
  }

  async markSeen(instanceIds: readonly string[], now: Date): Promise<void> {
    if (instanceIds.length === 0) return;
    // NOT EXISTS reads the table as it was before this statement, so the
    // whole first batch is stamped -infinity (pre-existing), later ones now.
    await this.sql`
      INSERT INTO automation_instances_seen (instance_id, first_seen_at)
      SELECT id,
        CASE WHEN EXISTS (SELECT 1 FROM automation_instances_seen)
          THEN ${now.toISOString()}::timestamptz
          ELSE '-infinity'::timestamptz
        END
      FROM unnest(${this.sql.array([...instanceIds])}::text[]) AS id
      ON CONFLICT (instance_id) DO NOTHING
    `;
  }

  async seenAfter(instanceId: string, since: string): Promise<boolean> {
    const rows = await this.sql`
      SELECT 1 FROM automation_instances_seen
      WHERE instance_id = ${instanceId}
        AND first_seen_at > ${since}::timestamptz
      LIMIT 1
    `;
    return rows.length > 0;
  }

  async has(instanceId: string, scheduleId: string): Promise<boolean> {
    const rows = await this.sql`
      SELECT 1
      FROM automation_instance_ready_runs
      WHERE instance_id = ${instanceId} AND schedule_id = ${scheduleId}
      LIMIT 1
    `;
    return rows.length > 0;
  }

  async get(instanceId: string): Promise<{
    instanceId: string;
    scheduleId: string;
    jobId: string;
    createdAt: string;
  } | null> {
    const [row] = await this.sql<
      Array<{
        instance_id: string;
        schedule_id: string;
        job_id: string;
        created_at: Date | string;
      }>
    >`
      SELECT instance_id, schedule_id, job_id, created_at
      FROM automation_instance_ready_runs
      WHERE instance_id = ${instanceId}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (!row) return null;
    return {
      instanceId: row.instance_id,
      scheduleId: row.schedule_id,
      jobId: row.job_id,
      createdAt: iso(row.created_at) ?? "",
    };
  }
}

const toView = (record: ScheduleRecord): AutomationSchedule => ({
  id: record.id,
  scriptId: record.scriptId,
  scriptVersionId: record.scriptVersionId,
  trigger: record.trigger,
  cron: record.cron,
  timeZone: record.timeZone,
  instanceIds: record.instanceIds,
  status: record.status,
  ownerUserId: record.ownerUserId,
  nextRunAt: record.nextRunAt,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

const ownerCanRun = (
  owner: ScheduleOwner | null,
  definition: ScriptDefinition,
): boolean => {
  if (!owner || owner.status !== "active") return false;
  if (!owner.permissions.includes(PERMISSIONS.AUTOMATION_JOB_RUN)) return false;
  if (
    scriptRequiresShellPermission(definition) &&
    !owner.permissions.includes(PERMISSIONS.AUTOMATION_ACTION_SHELL)
  )
    return false;
  return true;
};

export class ScheduleRegistry {
  constructor(
    private readonly store: AutomationScheduleStore,
    private readonly scripts: ScriptRegistry,
    private readonly jobs: AutomationStore,
    private readonly owners: ScheduleOwnerDirectory,
    private readonly audit: ScheduleAuditSink,
    private readonly readyRuns: InstanceReadyRunStore,
    private readonly jobStatus: (jobId: string) => Promise<JobStatus | null>,
    private readonly now: () => Date = () => new Date(),
    private readonly jobAudit: JobAuditSink = noopJobAudit,
  ) {}

  async create(input: {
    actorUserId: string;
    actorPermissions: readonly string[];
    scriptId: string;
    version?: number;
    trigger: ScheduleTrigger;
    cron?: string;
    timeZone: string;
    instanceIds?: string[];
    audit?: ConfigAuditContext;
  }): Promise<AutomationSchedule> {
    if (
      !input.actorPermissions.includes(PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE)
    )
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有管理定时计划的权限",
        403,
      );
    const timeZone = (() => {
      try {
        return assertIanaTimeZone(input.timeZone);
      } catch (error) {
        throw new PlatformError(
          "VALIDATION_FAILED",
          error instanceof Error ? error.message : "时区无效",
          400,
        );
      }
    })();
    const published = await this.scripts.publishedVersion(
      input.scriptId,
      input.version,
    );
    const now = this.now();
    let cron = EVENT_CRON;
    let nextRunAt: string | null = null;
    const instanceIds = input.instanceIds ?? [];
    if (input.trigger === "cron") {
      if (!input.cron)
        throw new PlatformError(
          "VALIDATION_FAILED",
          "cron 计划必须提供表达式",
          400,
        );
      try {
        parseFiveFieldCron(input.cron);
        nextRunAt = nextCronUtc(input.cron, timeZone, now).toISOString();
      } catch (error) {
        throw new PlatformError(
          "VALIDATION_FAILED",
          error instanceof Error ? error.message : "cron 无效",
          400,
        );
      }
      cron = input.cron;
      if (instanceIds.length === 0)
        throw new PlatformError(
          "VALIDATION_FAILED",
          "cron 计划必须指定实例",
          400,
        );
    }
    const record: ScheduleRecord = {
      id: randomUUID(),
      scriptId: input.scriptId,
      scriptVersionId: published.id,
      trigger: input.trigger,
      cron,
      timeZone,
      instanceIds,
      ownerUserId: input.actorUserId,
      status: "active",
      nextRunAt,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    const inserted = await this.store.insert(record);
    const context = auditContext(
      input.actorUserId,
      input.audit,
      `schedule_${record.id}_${now.getTime()}`,
    );
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: context.actorLabel,
      action: "automation.schedule.created",
      targetId: record.id,
      correlationId: context.correlationId,
      metadata: {
        scriptId: record.scriptId,
        version: published.version,
        trigger: record.trigger,
        cron: record.trigger === "cron" ? record.cron : null,
        timeZone,
        instanceIds,
      },
    });
    return toView(inserted);
  }

  /** Active schedules still running a script; a script is not deleted under them. */
  async activeForScript(scriptId: string): Promise<AutomationSchedule[]> {
    return (await this.store.list())
      .filter(
        (record) => record.scriptId === scriptId && record.status === "active",
      )
      .map(toView);
  }

  async list(): Promise<AutomationSchedule[]> {
    return (await this.store.list()).map(toView);
  }

  async get(id: string): Promise<AutomationSchedule> {
    const record = await this.store.get(id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "计划不存在", 404);
    return toView(record);
  }

  async delete(
    id: string,
    actorPermissions: readonly string[],
    by?: { actorUserId: string; audit?: ConfigAuditContext },
  ): Promise<void> {
    if (!actorPermissions.includes(PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有管理定时计划的权限",
        403,
      );
    const existing = await this.store.get(id);
    const deleted = await this.store.delete(id);
    if (!deleted || !existing)
      throw new PlatformError("VALIDATION_FAILED", "计划不存在", 404);
    const actorId = by?.actorUserId ?? existing.ownerUserId;
    const context = auditContext(
      actorId,
      by?.audit,
      `schedule_${id}_${this.now().getTime()}`,
    );
    await this.audit.record({
      actorId,
      actorLabel: context.actorLabel,
      action: "automation.schedule.deleted",
      targetId: id,
      correlationId: context.correlationId,
      metadata: {
        scriptId: existing.scriptId,
        trigger: existing.trigger,
        ownerUserId: existing.ownerUserId,
      },
    });
  }

  async tick(): Promise<number> {
    const now = this.now();
    const due = await this.store.listDueCron(now);
    let fired = 0;
    for (const schedule of due) {
      const did = await this.fire(schedule, schedule.instanceIds, now);
      if (did) fired += 1;
      if ((await this.store.get(schedule.id))?.status === "active") {
        const next = nextCronUtc(schedule.cron, schedule.timeZone, now);
        await this.store.updateAfterFire(schedule.id, next.toISOString(), now);
      }
    }
    return fired;
  }

  /** Called with every instance the Controller lists, each tick. */
  async markInstancesSeen(
    instanceIds: readonly string[],
    now = this.now(),
  ): Promise<void> {
    await this.readyRuns.markSeen(instanceIds, now);
  }

  /**
   * Runs ready schedules for a newly created instance that became available:
   * only instances first seen after the schedule was created, and only those
   * the schedule names when it names any. Before T15-fix-1 a new schedule
   * fired at once on every instance already available, whoever's they were.
   */
  async handleInstanceReady(instanceId: string): Promise<number> {
    const schedules = await this.store.listInstanceReady();
    let fired = 0;
    for (const schedule of schedules) {
      if (
        schedule.instanceIds.length > 0 &&
        !schedule.instanceIds.includes(instanceId)
      )
        continue;
      if (!(await this.readyRuns.seenAfter(instanceId, schedule.createdAt)))
        continue;
      if (await this.readyRuns.has(instanceId, schedule.id)) continue;
      const jobId = await this.fire(schedule, [instanceId], this.now(), {
        recordReady: instanceId,
      });
      if (jobId) fired += 1;
    }
    return fired;
  }

  async getInstanceReadyRun(
    instanceId: string,
  ): Promise<AutomationInstanceReadyRun | null> {
    const run = await this.readyRuns.get(instanceId);
    if (!run) return null;
    const schedule = await this.store.get(run.scheduleId);
    if (!schedule)
      throw new PlatformError("VALIDATION_FAILED", "计划不存在", 404);
    const jobStatus = (await this.jobStatus(run.jobId)) ?? "queued";
    return {
      instanceId: run.instanceId,
      scheduleId: run.scheduleId,
      jobId: run.jobId,
      jobStatus,
      scriptId: schedule.scriptId,
      createdAt: run.createdAt,
    };
  }

  private async fire(
    schedule: ScheduleRecord,
    instanceIds: readonly string[],
    now: Date,
    options: { recordReady?: string } = {},
  ): Promise<string | null> {
    const published = await this.scripts.publishedVersion(
      schedule.scriptId,
      undefined,
    );
    const owner = await this.owners.getOwner(schedule.ownerUserId);
    if (!ownerCanRun(owner, published.definition)) {
      await this.store.suspend(schedule.id, now);
      await this.audit.record({
        actorId: schedule.ownerUserId,
        actorLabel: owner?.username ?? schedule.ownerUserId,
        action: "automation.schedule.suspended",
        targetId: schedule.id,
        correlationId: `schedule_${schedule.id}_${now.getTime()}`,
        metadata: {
          reason:
            owner?.status !== "active"
              ? "owner_disabled"
              : "owner_deprivileged",
          trigger: schedule.trigger,
        },
      });
      return null;
    }
    const targets: AutomationTarget[] = instanceIds.map((instanceId) => ({
      instanceId,
      hostId: "local",
    }));
    if (targets.length === 0) return null;
    const job = await this.jobs.enqueue({
      actorUserId: schedule.ownerUserId,
      ownerUserId: schedule.ownerUserId,
      action: {
        type: "script.run",
        scriptId: schedule.scriptId,
        version: published.version,
        definition: published.definition,
      },
      targets,
      idempotencyKey: `schedule:${schedule.id}:${schedule.nextRunAt ?? options.recordReady ?? now.toISOString()}`,
      audit: {
        actorLabel: owner?.username ?? schedule.ownerUserId,
        actorType: "user",
        trigger: schedule.trigger === "cron" ? "schedule" : "event",
        correlationId: `schedule_${schedule.id}_${now.getTime()}`,
      },
    });
    await this.jobAudit.record({
      actorType: "user",
      actorId: schedule.ownerUserId,
      actorLabel: owner?.username ?? schedule.ownerUserId,
      action: JOB_AUDIT_ACTIONS.created,
      targetType: "automation_job",
      targetId: job.id,
      result: "succeeded",
      correlationId: `schedule_${schedule.id}_${now.getTime()}`,
      metadata: {
        ownerUserId: schedule.ownerUserId,
        trigger: schedule.trigger === "cron" ? "schedule" : "event",
        scheduleId: schedule.id,
        scriptId: schedule.scriptId,
        instanceIds: [...instanceIds],
        executor: "system",
      },
    });
    if (options.recordReady)
      await this.readyRuns.insert({
        instanceId: options.recordReady,
        scheduleId: schedule.id,
        jobId: job.id,
      });
    return job.id;
  }
}
