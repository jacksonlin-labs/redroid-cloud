import type { Sql } from "postgres";

import { jsonbParameter } from "./json-value.js";

import {
  latestTaskStatuses,
  rollup,
  jobActionPayload,
  type AutomationStore,
} from "./store.js";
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
import { isoTimestampOrNull } from "./timestamps.js";

type JobRow = {
  id: string;
  status: JobStatus;
  actor_user_id: string;
  owner_user_id: string;
  action_json: Record<string, unknown>;
  idempotency_key: string | null;
  error_code: string | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
};

type TaskRow = {
  id: string;
  job_id: string;
  instance_id: string;
  attempt: number;
  status: TaskStatus;
  error_code: TaskErrorCode | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  action_json: Record<string, unknown>;
};

const iso = isoTimestampOrNull;

const hostOf = (
  actionJson: Record<string, unknown>,
  instanceId: string,
): string => {
  const map = actionJson.hostByInstance;
  if (!map || typeof map !== "object") return "";
  const value = (map as Record<string, unknown>)[instanceId];
  return typeof value === "string" ? value : "";
};

const jobFrom = (row: JobRow): AutomationJobRecord => ({
  id: row.id,
  status: row.status,
  actorUserId: row.actor_user_id,
  ownerUserId: row.owner_user_id,
  actionJson: row.action_json,
  idempotencyKey: row.idempotency_key,
  errorCode: row.error_code,
  startedAt: iso(row.started_at),
  finishedAt: iso(row.finished_at),
  createdAt: iso(row.created_at) ?? "",
});

const taskFrom = (row: TaskRow): AutomationTaskRunRecord => ({
  id: row.id,
  jobId: row.job_id,
  instanceId: row.instance_id,
  hostId: hostOf(row.action_json, row.instance_id),
  attempt: row.attempt,
  status: row.status,
  errorCode: row.error_code,
  startedAt: iso(row.started_at),
  finishedAt: iso(row.finished_at),
  createdAt: iso(row.created_at) ?? "",
});

export class PostgresOccupancy implements OccupancyPort {
  constructor(private readonly sql: Sql) {}

  async isHumanHolding(
    instanceId: string,
    options?: OccupancyQuery,
  ): Promise<boolean> {
    const exclude = options?.excludeControlSessionId ?? null;
    const rows = await this.sql`
      SELECT 1
      FROM control_session_records c
      JOIN device_bindings b ON b.id = c.device_binding_id
      WHERE b.controller_instance_id = ${instanceId}
        AND c.status IN ('requested','acquiring','active','reconnecting','releasing')
        AND (${exclude}::uuid IS NULL OR c.id <> ${exclude}::uuid)
      LIMIT 1
    `;
    return rows.length > 0;
  }
}

export class PostgresAutomationStore implements AutomationStore {
  constructor(private readonly sql: Sql) {}

  async enqueue(input: EnqueueJobInput): Promise<AutomationJobRecord> {
    if (input.targets.length === 0)
      throw new Error("automation job requires at least one target");
    const hostByInstance = Object.fromEntries(
      input.targets.map((target) => [target.instanceId, target.hostId]),
    );
    return this.sql.begin(async (tx) => {
      const [job] = await tx<JobRow[]>`
        INSERT INTO automation_jobs (
          action_json, actor_user_id, owner_user_id, idempotency_key, status
        )
        VALUES (
          ${jsonbParameter(tx, jobActionPayload(input, hostByInstance))}::jsonb,
          ${input.actorUserId},
          ${input.ownerUserId},
          ${input.idempotencyKey ?? null},
          'queued'
        )
        RETURNING id, status, actor_user_id, owner_user_id, action_json,
          idempotency_key, error_code, started_at, finished_at, created_at
      `;
      if (!job) throw new Error("automation job insert returned no row");
      for (const target of input.targets) {
        await tx`
          INSERT INTO automation_task_runs (job_id, instance_id, attempt, status)
          VALUES (${job.id}, ${target.instanceId}, 1, 'queued')
        `;
      }
      return jobFrom(job);
    });
  }

  async findByIdempotency(
    actorUserId: string,
    idempotencyKey: string,
  ): Promise<AutomationJobRecord | null> {
    const [row] = await this.sql<JobRow[]>`
      SELECT id, status, actor_user_id, owner_user_id, action_json,
        idempotency_key, error_code, started_at, finished_at, created_at
      FROM automation_jobs
      WHERE actor_user_id = ${actorUserId} AND idempotency_key = ${idempotencyKey}
      LIMIT 1
    `;
    return row ? jobFrom(row) : null;
  }

  async retryFailed(jobId: string): Promise<AutomationTaskRunRecord[]> {
    return this.sql.begin(async (tx) => {
      const existing = await tx<TaskRow[]>`
        SELECT r.id, r.job_id, r.instance_id, r.attempt, r.status, r.error_code,
          r.started_at, r.finished_at, r.created_at, j.action_json
        FROM automation_task_runs r
        JOIN automation_jobs j ON j.id = r.job_id
        WHERE r.job_id = ${jobId}
        ORDER BY r.created_at, r.id
      `;
      const created: AutomationTaskRunRecord[] = [];
      const seen = new Set<string>();
      const active = new Set(
        existing
          .filter((row) => row.status === "queued" || row.status === "running")
          .map((row) => row.instance_id),
      );
      for (const row of existing) {
        const task = taskFrom(row);
        if (task.status !== "failed") continue;
        if (!task.errorCode || !RETRYABLE_ERROR_CODES.has(task.errorCode))
          continue;
        if (active.has(task.instanceId) || seen.has(task.instanceId)) continue;
        seen.add(task.instanceId);
        const attempt =
          Math.max(
            ...existing
              .filter((item) => item.instance_id === task.instanceId)
              .map((item) => item.attempt),
          ) + 1;
        const [inserted] = await tx<Array<Omit<TaskRow, "action_json">>>`
          INSERT INTO automation_task_runs (job_id, instance_id, attempt, status)
          VALUES (${jobId}, ${task.instanceId}, ${attempt}, 'queued')
          RETURNING id, job_id, instance_id, attempt, status, error_code,
            started_at, finished_at, created_at
        `;
        if (!inserted) throw new Error("retry insert returned no row");
        created.push(taskFrom({ ...inserted, action_json: row.action_json }));
      }
      return created;
    });
  }

  async listJobs(): Promise<AutomationJobRecord[]> {
    const rows = await this.sql<JobRow[]>`
      SELECT id, status, actor_user_id, owner_user_id, action_json,
        idempotency_key, error_code, started_at, finished_at, created_at
      FROM automation_jobs
      ORDER BY created_at DESC, id DESC
    `;
    return rows.map(jobFrom);
  }

  async claim(
    limits: AutomationLimits,
  ): Promise<AutomationTaskRunRecord | null> {
    return this.sql.begin(async (tx) => {
      const [candidate] = await tx<TaskRow[]>`
        WITH claimed AS (
          SELECT id
          FROM automation_task_runs
          WHERE status = 'queued'
          ORDER BY created_at, id
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        SELECT r.id, r.job_id, r.instance_id, r.attempt, r.status, r.error_code,
          r.started_at, r.finished_at, r.created_at, j.action_json
        FROM claimed
        JOIN automation_task_runs r ON r.id = claimed.id
        JOIN automation_jobs j ON j.id = r.job_id
      `;
      if (!candidate) return null;
      const task = taskFrom(candidate);
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`automation:${task.instanceId}`}))`;
      const [instanceBusy] = await tx<Array<{ n: string }>>`
        SELECT count(*)::text AS n
        FROM automation_task_runs
        WHERE instance_id = ${task.instanceId} AND status = 'running'
      `;
      if (Number(instanceBusy?.n ?? 0) > 0) return null;
      const [jobsRunning] = await tx<Array<{ n: string }>>`
        SELECT count(*)::text AS n
        FROM automation_jobs
        WHERE status = 'running'
      `;
      if (Number(jobsRunning?.n ?? 0) >= limits.maxConcurrentJobs) return null;
      const [hostRunning] = await tx<Array<{ n: string }>>`
        SELECT count(*)::text AS n
        FROM automation_task_runs r
        JOIN automation_jobs j ON j.id = r.job_id
        WHERE r.status = 'running'
          AND j.action_json -> 'hostByInstance' ->> r.instance_id = ${task.hostId}
      `;
      if (Number(hostRunning?.n ?? 0) >= limits.maxDevicesPerHost) return null;
      const [updated] = await tx<TaskRow[]>`
        UPDATE automation_task_runs AS run
        SET status = 'running', started_at = now(), updated_at = now()
        FROM automation_jobs j
        WHERE run.id = ${task.id} AND run.status = 'queued' AND j.id = run.job_id
        RETURNING run.id, run.job_id, run.instance_id, run.attempt, run.status,
          run.error_code, run.started_at, run.finished_at, run.created_at,
          j.action_json
      `;
      if (!updated) return null;
      await tx`
        UPDATE automation_jobs
        SET status = 'running',
            started_at = COALESCE(started_at, now()),
            updated_at = now()
        WHERE id = ${task.jobId} AND status = 'queued'
      `;
      return taskFrom(updated);
    });
  }

  async isHumanHolding(
    instanceId: string,
    options?: OccupancyQuery,
  ): Promise<boolean> {
    return new PostgresOccupancy(this.sql).isHumanHolding(instanceId, options);
  }

  async failTask(taskId: string, errorCode: TaskErrorCode) {
    return this.finishTask(taskId, "failed", errorCode);
  }

  async succeedTask(taskId: string) {
    return this.finishTask(taskId, "succeeded", null);
  }

  async cancelTask(taskId: string) {
    return this.finishTask(taskId, "cancelled", null);
  }

  async insertStep(input: {
    taskRunId: string;
    stepId: string;
    sequence: number;
    status?: "succeeded" | "failed";
    errorMessage?: string | null;
  }): Promise<AutomationStepRunRecord> {
    const [row] = await this.sql<
      Array<{
        id: string;
        task_run_id: string;
        step_id: string;
        sequence: number;
        status: TaskStatus;
        error_message: string | null;
      }>
    >`
      INSERT INTO automation_step_runs (
        task_run_id, step_id, sequence, status, error_message
      )
      VALUES (
        ${input.taskRunId}, ${input.stepId}, ${input.sequence},
        ${input.status ?? "succeeded"}, ${input.errorMessage ?? null}
      )
      RETURNING id, task_run_id, step_id, sequence, status, error_message
    `;
    if (!row) throw new Error("automation step insert returned no row");
    return {
      id: row.id,
      taskRunId: row.task_run_id,
      stepId: row.step_id,
      sequence: row.sequence,
      status: row.status,
      errorMessage: row.error_message,
    };
  }

  async listSteps(taskRunId: string): Promise<AutomationStepRunRecord[]> {
    const rows = await this.sql<
      Array<{
        id: string;
        task_run_id: string;
        step_id: string;
        sequence: number;
        status: TaskStatus;
        error_message: string | null;
      }>
    >`
      SELECT id, task_run_id, step_id, sequence, status, error_message
      FROM automation_step_runs
      WHERE task_run_id = ${taskRunId}
      ORDER BY sequence ASC, id ASC
    `;
    return rows.map((row) => ({
      id: row.id,
      taskRunId: row.task_run_id,
      stepId: row.step_id,
      sequence: row.sequence,
      status: row.status,
      errorMessage: row.error_message,
    }));
  }

  async getJob(jobId: string): Promise<AutomationJobRecord | null> {
    const [row] = await this.sql<JobRow[]>`
      SELECT id, status, actor_user_id, owner_user_id, action_json,
        idempotency_key, error_code, started_at, finished_at, created_at
      FROM automation_jobs
      WHERE id = ${jobId}
    `;
    return row ? jobFrom(row) : null;
  }

  async listTasks(jobId: string): Promise<AutomationTaskRunRecord[]> {
    const rows = await this.sql<TaskRow[]>`
      SELECT r.id, r.job_id, r.instance_id, r.attempt, r.status, r.error_code,
        r.started_at, r.finished_at, r.created_at, j.action_json
      FROM automation_task_runs r
      JOIN automation_jobs j ON j.id = r.job_id
      WHERE r.job_id = ${jobId}
      ORDER BY r.created_at, r.id
    `;
    return rows.map(taskFrom);
  }

  async runningLease(
    instanceId: string,
  ): Promise<AutomationTaskRunRecord | null> {
    const [row] = await this.sql<TaskRow[]>`
      SELECT r.id, r.job_id, r.instance_id, r.attempt, r.status, r.error_code,
        r.started_at, r.finished_at, r.created_at, j.action_json
      FROM automation_task_runs r
      JOIN automation_jobs j ON j.id = r.job_id
      WHERE r.instance_id = ${instanceId} AND r.status = 'running'
      LIMIT 1
    `;
    return row ? taskFrom(row) : null;
  }

  async queueSnapshot(): Promise<QueueSnapshot> {
    const [queued] = await this.sql<Array<{ n: string }>>`
      SELECT count(*)::text AS n FROM automation_task_runs WHERE status = 'queued'
    `;
    const [jobs] = await this.sql<Array<{ n: string }>>`
      SELECT count(*)::text AS n FROM automation_jobs WHERE status = 'running'
    `;
    const hosts = await this.sql<Array<{ host_id: string; n: string }>>`
      SELECT j.action_json -> 'hostByInstance' ->> r.instance_id AS host_id,
             count(*)::text AS n
      FROM automation_task_runs r
      JOIN automation_jobs j ON j.id = r.job_id
      WHERE r.status = 'running'
      GROUP BY 1
    `;
    const hostRunning: Record<string, number> = {};
    for (const row of hosts)
      if (row.host_id) hostRunning[row.host_id] = Number(row.n);
    return {
      depth: Number(queued?.n ?? 0),
      globalRunning: Number(jobs?.n ?? 0),
      hostRunning,
    };
  }

  async refreshJob(jobId: string): Promise<AutomationJobRecord> {
    const tasks = await this.listTasks(jobId);
    const status = rollup(latestTaskStatuses(tasks));
    const [row] = await this.sql<JobRow[]>`
      UPDATE automation_jobs
      SET status = ${status},
          finished_at = CASE
            WHEN ${status} IN ('queued','running') THEN NULL
            ELSE COALESCE(finished_at, now())
          END,
          updated_at = now()
      WHERE id = ${jobId}
      RETURNING id, status, actor_user_id, owner_user_id, action_json,
        idempotency_key, error_code, started_at, finished_at, created_at
    `;
    if (!row) throw new Error(`unknown job ${jobId}`);
    return jobFrom(row);
  }

  private async finishTask(
    taskId: string,
    status: TaskStatus,
    errorCode: TaskErrorCode | null,
  ): Promise<AutomationTaskRunRecord> {
    const [row] = await this.sql<TaskRow[]>`
      UPDATE automation_task_runs AS run
      SET status = ${status},
          error_code = ${errorCode},
          finished_at = now(),
          updated_at = now()
      FROM automation_jobs j
      WHERE run.id = ${taskId}
        AND run.status IN ('queued','running')
        AND j.id = run.job_id
      RETURNING run.id, run.job_id, run.instance_id, run.attempt, run.status,
        run.error_code, run.started_at, run.finished_at, run.created_at,
        j.action_json
    `;
    if (row) return taskFrom(row);
    const [current] = await this.sql<TaskRow[]>`
      SELECT r.id, r.job_id, r.instance_id, r.attempt, r.status, r.error_code,
        r.started_at, r.finished_at, r.created_at, j.action_json
      FROM automation_task_runs r
      JOIN automation_jobs j ON j.id = r.job_id
      WHERE r.id = ${taskId}
    `;
    if (!current) throw new Error(`unknown task ${taskId}`);
    return taskFrom(current);
  }
}
