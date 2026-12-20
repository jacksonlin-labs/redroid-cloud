import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import {
  PERMISSIONS,
  scriptWatcherSchema,
  type AgentRunStatus,
  type AgentRunView,
  type AgentRunSummary,
  type CreateAgentRunRequest,
  type MaterializeAgentRunResult,
  type ScriptWatcher,
} from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import type { OccupancyPort } from "./types.js";
import type { AgentModelConfigStore } from "./model-configs.js";
import type { ScriptRegistry } from "./scripts.js";
import { materializeAgentTrajectory } from "./agent-materialize.js";
import { toJsonValue, jsonbParameter } from "./json-value.js";
import {
  runAgentLoop,
  type AgentLoopResult,
  type AgentStepSnapshot,
} from "./agent-loop.js";
import type { LlmTurn } from "./llm.js";
import type { ToolContext } from "@redroid/mcp-tools";
import { isoTimestampOrNull } from "./timestamps.js";
import type { JobAuditSource } from "./job-audit.js";

export type AgentRunRecord = {
  id: string;
  jobId: string | null;
  modelConfigId: string;
  actorUserId: string;
  instanceId: string;
  goal: string;
  status: AgentRunStatus;
  allowDestructive: boolean;
  maxSteps: number | null;
  maxDurationMs: number | null;
  tokenBudget: number | null;
  tokenUsed: number;
  vision: boolean;
  cancelRequested: boolean;
  /** Set by a human takeover; the loop halts as paused at its next check. */
  takeoverRequested: boolean;
  watchers: ScriptWatcher[];
  materializedScriptId: string | null;
  controlSessionId: string | null;
  parentTaskRunId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AgentStepRecord = {
  id: string;
  runId: string;
  sequence: number;
  toolName: string | null;
  inputJson: unknown;
  outputJson: unknown;
  status: "queued" | "running" | "succeeded" | "failed";
  errorMessage: string | null;
  thinkingSummary: string | null;
  resultSummary: string | null;
  screenshotRef: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AgentRunAuditEvent = {
  actorId: string;
  actorLabel: string;
  action: string;
  targetId: string;
  correlationId: string;
  metadata: Record<string, unknown>;
};

export interface AgentRunAuditSink {
  record(event: AgentRunAuditEvent): Promise<void>;
}

export interface AgentTakeoverPort {
  acquire(input: {
    instanceId: string;
    actorUserId: string;
    actorLabel: string;
    correlationId: string;
  }): Promise<void>;
}

export interface AgentRunStore {
  insert(record: AgentRunRecord): Promise<AgentRunRecord>;
  get(id: string): Promise<AgentRunRecord | null>;
  list(): Promise<AgentRunRecord[]>;
  /** Never writes takeoverRequested: only requestTakeover sets it. */
  update(record: AgentRunRecord): Promise<AgentRunRecord>;
  /**
   * Flags a run for takeover. A queued run is paused on the spot, so the
   * worker never claims it after the human has the device; a running one is
   * left to halt at its next check. Null when it was neither.
   */
  requestTakeover(id: string): Promise<AgentRunStatus | null>;
  claimQueued(): Promise<AgentRunRecord | null>;
  /** The running run driving the device through this control session. */
  findRunningBySession(
    controlSessionId: string,
  ): Promise<AgentRunRecord | null>;
  appendStep(step: AgentStepRecord): Promise<void>;
  replaceSteps(runId: string, steps: readonly AgentStepRecord[]): Promise<void>;
  listSteps(runId: string): Promise<AgentStepRecord[]>;
}

const iso = isoTimestampOrNull;

const nowIso = (): string => new Date().toISOString();

export class MemoryAgentRunStore implements AgentRunStore {
  readonly runs = new Map<string, AgentRunRecord>();
  readonly steps = new Map<string, AgentStepRecord[]>();

  async insert(record: AgentRunRecord): Promise<AgentRunRecord> {
    this.runs.set(record.id, record);
    this.steps.set(record.id, []);
    return record;
  }

  async get(id: string): Promise<AgentRunRecord | null> {
    return this.runs.get(id) ?? null;
  }

  async list(): Promise<AgentRunRecord[]> {
    return [...this.runs.values()].sort((left, right) => {
      if (left.createdAt === right.createdAt)
        return right.id.localeCompare(left.id);
      return right.createdAt.localeCompare(left.createdAt);
    });
  }

  async update(record: AgentRunRecord): Promise<AgentRunRecord> {
    const stored = {
      ...record,
      takeoverRequested:
        this.runs.get(record.id)?.takeoverRequested ?? record.takeoverRequested,
    };
    this.runs.set(record.id, stored);
    return stored;
  }

  async requestTakeover(id: string): Promise<AgentRunStatus | null> {
    const record = this.runs.get(id);
    if (!record || (record.status !== "queued" && record.status !== "running"))
      return null;
    const queued = record.status === "queued";
    const timestamp = nowIso();
    const flagged: AgentRunRecord = {
      ...record,
      takeoverRequested: true,
      status: queued ? "paused" : record.status,
      finishedAt: queued ? timestamp : record.finishedAt,
      updatedAt: timestamp,
    };
    this.runs.set(id, flagged);
    return flagged.status;
  }

  async findRunningBySession(
    controlSessionId: string,
  ): Promise<AgentRunRecord | null> {
    return (
      [...this.runs.values()].find(
        (record) =>
          record.status === "running" &&
          record.controlSessionId === controlSessionId,
      ) ?? null
    );
  }

  async claimQueued(): Promise<AgentRunRecord | null> {
    const queued = [...this.runs.values()]
      .filter(
        (record) =>
          record.status === "queued" && record.parentTaskRunId === null,
      )
      .sort((left, right) => {
        if (left.createdAt === right.createdAt)
          return left.id.localeCompare(right.id);
        return left.createdAt.localeCompare(right.createdAt);
      });
    const record = queued[0];
    if (!record) return null;
    const timestamp = nowIso();
    const running: AgentRunRecord = {
      ...record,
      status: "running",
      startedAt: record.startedAt ?? timestamp,
      updatedAt: timestamp,
    };
    this.runs.set(running.id, running);
    return running;
  }

  async appendStep(step: AgentStepRecord): Promise<void> {
    const steps = this.steps.get(step.runId) ?? [];
    steps.push(step);
    this.steps.set(step.runId, steps);
  }

  async replaceSteps(
    runId: string,
    steps: readonly AgentStepRecord[],
  ): Promise<void> {
    this.steps.set(runId, [...steps]);
  }

  async listSteps(runId: string): Promise<AgentStepRecord[]> {
    return [...(this.steps.get(runId) ?? [])].sort(
      (left, right) => left.sequence - right.sequence,
    );
  }
}

export class MemoryAgentRunAuditSink implements AgentRunAuditSink {
  readonly events: AgentRunAuditEvent[] = [];

  async record(event: AgentRunAuditEvent): Promise<void> {
    this.events.push(event);
  }
}

type RunRow = {
  id: string;
  job_id: string | null;
  model_config_id: string;
  actor_user_id: string;
  instance_id: string;
  goal: string;
  status: string;
  allow_destructive: boolean;
  max_steps: number | null;
  max_duration_ms: number | null;
  token_budget: number | null;
  token_used: number;
  vision: boolean;
  cancel_requested: boolean;
  takeover_requested: boolean;
  watchers_json: unknown;
  materialized_script_id: string | null;
  control_session_id: string | null;
  parent_task_run_id: string | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type StepRow = {
  id: string;
  run_id: string;
  sequence: number;
  tool_name: string | null;
  input_json: unknown;
  output_json: unknown;
  status: string;
  error_message: string | null;
  thinking_summary: string | null;
  result_summary: string | null;
  screenshot_ref: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const asStatus = (value: string): AgentRunStatus => {
  switch (value) {
    case "queued":
    case "running":
    case "partial":
    case "succeeded":
    case "failed":
    case "cancelled":
    case "budget_exhausted":
    case "paused":
      return value;
    default:
      throw new Error(`unsupported agent run status: ${value}`);
  }
};

const asStepStatus = (value: string): AgentStepRecord["status"] => {
  switch (value) {
    case "queued":
    case "running":
    case "succeeded":
    case "failed":
      return value;
    default:
      throw new Error(`unsupported agent step status: ${value}`);
  }
};

const runFrom = (row: RunRow): AgentRunRecord => ({
  id: row.id,
  jobId: row.job_id,
  modelConfigId: row.model_config_id,
  actorUserId: row.actor_user_id,
  instanceId: row.instance_id,
  goal: row.goal,
  status: asStatus(row.status),
  allowDestructive: row.allow_destructive,
  maxSteps: row.max_steps,
  maxDurationMs: row.max_duration_ms,
  tokenBudget: row.token_budget,
  tokenUsed: row.token_used,
  vision: row.vision,
  cancelRequested: row.cancel_requested,
  takeoverRequested: row.takeover_requested,
  watchers: Array.isArray(row.watchers_json)
    ? (row.watchers_json as ScriptWatcher[])
    : [],
  materializedScriptId: row.materialized_script_id,
  controlSessionId: row.control_session_id,
  parentTaskRunId: row.parent_task_run_id,
  startedAt: iso(row.started_at),
  finishedAt: iso(row.finished_at),
  createdAt: iso(row.created_at) ?? "",
  updatedAt: iso(row.updated_at) ?? "",
});

const stepFrom = (row: StepRow): AgentStepRecord => ({
  id: row.id,
  runId: row.run_id,
  sequence: row.sequence,
  toolName: row.tool_name,
  inputJson: row.input_json,
  outputJson: row.output_json,
  status: asStepStatus(row.status),
  errorMessage: row.error_message,
  thinkingSummary: row.thinking_summary,
  resultSummary: row.result_summary,
  screenshotRef: row.screenshot_ref,
  createdAt: iso(row.created_at) ?? "",
  updatedAt: iso(row.updated_at) ?? "",
});

const RUN_COLUMNS = `id, job_id, model_config_id, actor_user_id, instance_id, goal,
        status, allow_destructive, max_steps, max_duration_ms, token_budget,
        token_used, vision, cancel_requested, takeover_requested, watchers_json,
        materialized_script_id, control_session_id, parent_task_run_id, started_at,
        finished_at, created_at, updated_at`;

const qualifyColumns = (alias: string, columns: string): string =>
  columns
    .split(",")
    .map((column) => `${alias}.${column.trim()}`)
    .join(", ");

export class PostgresAgentRunStore implements AgentRunStore {
  constructor(private readonly sql: Sql) {}

  async insert(record: AgentRunRecord): Promise<AgentRunRecord> {
    const [row] = await this.sql<RunRow[]>`
      INSERT INTO agent_runs (
        id, job_id, model_config_id, actor_user_id, instance_id, goal, status,
        allow_destructive, max_steps, max_duration_ms, token_budget, token_used,
        vision, cancel_requested, takeover_requested, watchers_json, materialized_script_id,
        control_session_id, parent_task_run_id, started_at, finished_at, created_at, updated_at
      )
      VALUES (
        ${record.id},
        ${record.jobId},
        ${record.modelConfigId},
        ${record.actorUserId},
        ${record.instanceId},
        ${record.goal},
        ${record.status},
        ${record.allowDestructive},
        ${record.maxSteps},
        ${record.maxDurationMs},
        ${record.tokenBudget},
        ${record.tokenUsed},
        ${record.vision},
        ${record.cancelRequested},
        ${record.takeoverRequested},
        ${jsonbParameter(this.sql, record.watchers)}::jsonb,
        ${record.materializedScriptId},
        ${record.controlSessionId},
        ${record.parentTaskRunId},
        ${record.startedAt}::timestamptz,
        ${record.finishedAt}::timestamptz,
        ${record.createdAt}::timestamptz,
        ${record.updatedAt}::timestamptz
      )
      RETURNING ${this.sql.unsafe(RUN_COLUMNS)}
    `;
    if (!row) throw new Error("agent run insert returned no row");
    return runFrom(row);
  }

  async get(id: string): Promise<AgentRunRecord | null> {
    const [row] = await this.sql<RunRow[]>`
      SELECT ${this.sql.unsafe(RUN_COLUMNS)}
      FROM agent_runs
      WHERE id = ${id}
    `;
    return row ? runFrom(row) : null;
  }

  async list(): Promise<AgentRunRecord[]> {
    const rows = await this.sql<RunRow[]>`
      SELECT ${this.sql.unsafe(RUN_COLUMNS)}
      FROM agent_runs
      ORDER BY created_at DESC, id DESC
    `;
    return rows.map(runFrom);
  }

  async update(record: AgentRunRecord): Promise<AgentRunRecord> {
    const [row] = await this.sql<RunRow[]>`
      UPDATE agent_runs
      SET
        status = ${record.status},
        token_used = ${record.tokenUsed},
        cancel_requested = ${record.cancelRequested},
        materialized_script_id = ${record.materializedScriptId},
        control_session_id = ${record.controlSessionId},
        started_at = ${record.startedAt}::timestamptz,
        finished_at = ${record.finishedAt}::timestamptz,
        updated_at = ${record.updatedAt}::timestamptz
      WHERE id = ${record.id}
      RETURNING ${this.sql.unsafe(RUN_COLUMNS)}
    `;
    if (!row) throw new Error("agent run update returned no row");
    return runFrom(row);
  }

  async requestTakeover(id: string): Promise<AgentRunStatus | null> {
    // SET expressions read the old row, so a queued run becomes paused here
    // atomically with respect to claimQueued.
    const [row] = await this.sql<Array<{ status: string }>>`
      UPDATE agent_runs
      SET takeover_requested = true,
        status = CASE WHEN status = 'queued' THEN 'paused' ELSE status END,
        finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
        updated_at = now()
      WHERE id = ${id} AND status IN ('queued', 'running')
      RETURNING status
    `;
    return row ? asStatus(row.status) : null;
  }

  async findRunningBySession(
    controlSessionId: string,
  ): Promise<AgentRunRecord | null> {
    const [row] = await this.sql<RunRow[]>`
      SELECT ${this.sql.unsafe(RUN_COLUMNS)}
      FROM agent_runs
      WHERE control_session_id = ${controlSessionId} AND status = 'running'
      LIMIT 1
    `;
    return row ? runFrom(row) : null;
  }

  async claimQueued(): Promise<AgentRunRecord | null> {
    return this.sql.begin(async (tx) => {
      const [row] = await tx<RunRow[]>`
        WITH claimed AS (
          SELECT id
          FROM agent_runs
          WHERE status = 'queued'
            AND parent_task_run_id IS NULL
          ORDER BY created_at, id
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE agent_runs r
        SET
          status = 'running',
          started_at = COALESCE(r.started_at, now()),
          updated_at = now()
        FROM claimed
        WHERE r.id = claimed.id
        RETURNING ${tx.unsafe(qualifyColumns("r", RUN_COLUMNS))}
      `;
      return row ? runFrom(row) : null;
    });
  }

  async replaceSteps(
    runId: string,
    steps: readonly AgentStepRecord[],
  ): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`DELETE FROM agent_steps WHERE run_id = ${runId}`;
      for (const step of steps) {
        await tx`
          INSERT INTO agent_steps (
            id, run_id, sequence, tool_name, input_json, output_json, status,
            error_message, thinking_summary, result_summary, screenshot_ref,
            created_at, updated_at
          )
          VALUES (
            ${step.id},
            ${step.runId},
            ${step.sequence},
            ${step.toolName},
            ${jsonbParameter(tx, step.inputJson)}::jsonb,
            ${jsonbParameter(tx, step.outputJson)}::jsonb,
            ${step.status},
            ${step.errorMessage},
            ${step.thinkingSummary},
            ${step.resultSummary},
            ${step.screenshotRef},
            ${step.createdAt}::timestamptz,
            ${step.updatedAt}::timestamptz
          )
        `;
      }
    });
  }

  async appendStep(step: AgentStepRecord): Promise<void> {
    await this.sql`
      INSERT INTO agent_steps (
        id, run_id, sequence, tool_name, input_json, output_json, status,
        error_message, thinking_summary, result_summary, screenshot_ref,
        created_at, updated_at
      )
      VALUES (
        ${step.id},
        ${step.runId},
        ${step.sequence},
        ${step.toolName},
        ${jsonbParameter(this.sql, step.inputJson)}::jsonb,
        ${jsonbParameter(this.sql, step.outputJson)}::jsonb,
        ${step.status},
        ${step.errorMessage},
        ${step.thinkingSummary},
        ${step.resultSummary},
        ${step.screenshotRef},
        ${step.createdAt}::timestamptz,
        ${step.updatedAt}::timestamptz
      )
    `;
  }

  async listSteps(runId: string): Promise<AgentStepRecord[]> {
    const rows = await this.sql<StepRow[]>`
      SELECT id, run_id, sequence, tool_name, input_json, output_json, status,
        error_message, thinking_summary, result_summary, screenshot_ref,
        created_at, updated_at
      FROM agent_steps
      WHERE run_id = ${runId}
      ORDER BY sequence ASC
    `;
    return rows.map(stepFrom);
  }
}

export class PostgresAgentRunAuditSink implements AgentRunAuditSink {
  /** The process writing: "api" for requests and fires, "worker" for execution. */
  constructor(
    private readonly sql: Sql,
    private readonly source: JobAuditSource,
  ) {}

  async record(event: AgentRunAuditEvent): Promise<void> {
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
        'agent_run',
        ${event.targetId},
        'succeeded',
        ${event.correlationId},
        ${event.correlationId},
        ${jsonbParameter(this.sql, event.metadata)}::jsonb
      )
      RETURNING id
    `;
    if (!audit) throw new Error("agent run audit insert returned no row");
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

const toView = (
  record: AgentRunRecord,
  steps: readonly AgentStepRecord[],
): AgentRunView => ({
  id: record.id,
  instanceId: record.instanceId,
  modelConfigId: record.modelConfigId,
  actorUserId: record.actorUserId,
  goal: record.goal,
  status: record.status,
  allowDestructive: record.allowDestructive,
  maxSteps: record.maxSteps,
  maxDurationMs: record.maxDurationMs,
  tokenBudget: record.tokenBudget,
  tokenUsed: record.tokenUsed,
  vision: record.vision,
  watchers: record.watchers,
  materializedScriptId: record.materializedScriptId,
  steps: steps.map((step) => ({
    sequence: step.sequence,
    toolName: step.toolName,
    input: step.inputJson,
    output: step.outputJson,
    thinkingSummary: step.thinkingSummary,
    resultSummary: step.resultSummary,
    screenshotRef: step.screenshotRef,
    status: step.status,
    errorMessage: step.errorMessage,
    createdAt: step.createdAt,
  })),
  startedAt: record.startedAt,
  finishedAt: record.finishedAt,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

const snapshotToRecord = (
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

const toSummary = (record: AgentRunRecord): AgentRunSummary => ({
  id: record.id,
  instanceId: record.instanceId,
  goal: record.goal,
  status: record.status,
  actorUserId: record.actorUserId,
  tokenUsed: record.tokenUsed,
  createdAt: record.createdAt,
  finishedAt: record.finishedAt,
});

const TERMINAL_RUN_STATUSES = new Set<AgentRunStatus>([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
  "partial",
]);

const requireAgentView = (actorPermissions: readonly string[]): void => {
  if (
    !actorPermissions.includes(PERMISSIONS.AGENT_RUN_VIEW) &&
    !actorPermissions.includes(PERMISSIONS.AGENT_RUN)
  )
    throw new PlatformError(
      "PERMISSION_DENIED",
      "没有查看 Agent 任务的权限",
      403,
    );
};

const requireAgentRun = (actorPermissions: readonly string[]): void => {
  if (!actorPermissions.includes(PERMISSIONS.AGENT_RUN))
    throw new PlatformError(
      "PERMISSION_DENIED",
      "没有发起 Agent 任务的权限",
      403,
    );
};

const applyResult = (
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

export type TakeoverWait = {
  timeoutMs: number;
  intervalMs: number;
  sleep?: (ms: number) => Promise<void>;
};

// Under the gateway's 60s proxy timeout. The loop checks for a takeover after
// each model turn and before each tool, so one turn plus one tool is the wait.
const DEFAULT_TAKEOVER_WAIT: TakeoverWait = {
  timeoutMs: 45_000,
  intervalMs: 500,
};

export class AgentRunRegistry {
  constructor(
    private readonly store: AgentRunStore,
    private readonly models: AgentModelConfigStore,
    private readonly audit: AgentRunAuditSink,
    private readonly occupancy: OccupancyPort,
    private readonly takeoverPort?: AgentTakeoverPort,
    private readonly scripts?: ScriptRegistry,
    private readonly takeoverWait: TakeoverWait = DEFAULT_TAKEOVER_WAIT,
  ) {}

  async create(input: {
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
    request: CreateAgentRunRequest;
  }): Promise<AgentRunView> {
    if (!input.actorPermissions.includes(PERMISSIONS.AGENT_RUN))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有发起 Agent 任务的权限",
        403,
      );
    const model = await this.models.get(input.request.modelConfigId);
    if (!model)
      throw new PlatformError("VALIDATION_FAILED", "模型配置不存在", 404);
    const parsedWatchers =
      input.request.watchers === undefined
        ? []
        : (() => {
            const parsed = scriptWatcherSchema
              .array()
              .safeParse(input.request.watchers);
            if (!parsed.success)
              throw new PlatformError(
                "VALIDATION_FAILED",
                "watchers 格式不正确",
                400,
              );
            return parsed.data;
          })();
    const timestamp = nowIso();
    const record = await this.store.insert({
      id: randomUUID(),
      jobId: null,
      modelConfigId: input.request.modelConfigId,
      actorUserId: input.actorUserId,
      instanceId: input.request.instanceId,
      goal: input.request.goal,
      status: "queued",
      allowDestructive: input.request.allowDestructive === true,
      maxSteps: input.request.maxSteps ?? null,
      maxDurationMs: input.request.maxDurationMs ?? null,
      tokenBudget: input.request.tokenBudget ?? null,
      tokenUsed: 0,
      vision: input.request.vision === true,
      cancelRequested: false,
      takeoverRequested: false,
      watchers: parsedWatchers,
      materializedScriptId: null,
      controlSessionId: null,
      parentTaskRunId: null,
      startedAt: null,
      finishedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "agent.run.created",
      targetId: record.id,
      correlationId: input.correlationId,
      metadata: {
        instanceId: record.instanceId,
        modelConfigId: record.modelConfigId,
        allowDestructive: record.allowDestructive,
        maxSteps: record.maxSteps,
        maxDurationMs: record.maxDurationMs,
        tokenBudget: record.tokenBudget,
      },
    });
    return toView(record, []);
  }

  async get(
    id: string,
    actorPermissions: readonly string[],
  ): Promise<AgentRunView> {
    requireAgentView(actorPermissions);
    const record = await this.store.get(id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "Agent 任务不存在", 404);
    return toView(record, await this.store.listSteps(id));
  }

  async list(actorPermissions: readonly string[]): Promise<AgentRunSummary[]> {
    requireAgentView(actorPermissions);
    return (await this.store.list()).map(toSummary);
  }

  async cancel(input: {
    id: string;
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
  }): Promise<AgentRunView> {
    requireAgentRun(input.actorPermissions);
    const record = await this.store.get(input.id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "Agent 任务不存在", 404);
    if (TERMINAL_RUN_STATUSES.has(record.status))
      throw new PlatformError("VALIDATION_FAILED", "任务已结束，无法中止", 409);
    const timestamp = nowIso();
    const immediate = record.status !== "running";
    const updated = await this.store.update({
      ...record,
      cancelRequested: true,
      status: immediate ? "cancelled" : record.status,
      finishedAt: immediate ? timestamp : record.finishedAt,
      updatedAt: timestamp,
    });
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "agent.run.cancelled",
      targetId: record.id,
      correlationId: input.correlationId,
      metadata: {
        instanceId: record.instanceId,
        runActorUserId: record.actorUserId,
        tokenUsed: record.tokenUsed,
        executor: "system",
      },
    });
    return toView(updated, await this.store.listSteps(record.id));
  }

  async takeover(input: {
    id: string;
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
    acquire?: (instanceId: string) => Promise<void>;
  }): Promise<AgentRunView> {
    requireAgentRun(input.actorPermissions);
    const record = await this.store.get(input.id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "Agent 任务不存在", 404);
    if (TERMINAL_RUN_STATUSES.has(record.status))
      throw new PlatformError("VALIDATION_FAILED", "任务已结束，无法接管", 409);
    const takeoverPort = this.takeoverPort;
    const acquire =
      input.acquire ??
      (takeoverPort
        ? async (instanceId: string) => {
            await takeoverPort.acquire({
              instanceId,
              actorUserId: input.actorUserId,
              actorLabel: input.actorLabel,
              correlationId: input.correlationId,
            });
          }
        : null);
    if (!acquire)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "接管需要控制会话",
        503,
        false,
        { feature: "agent.takeover" },
      );
    const flagged = await this.store.requestTakeover(record.id);
    if (flagged !== null) await this.waitForHandBack(record);
    await acquire(record.instanceId);
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "agent.run.takeover",
      targetId: record.id,
      correlationId: input.correlationId,
      metadata: {
        instanceId: record.instanceId,
        runActorUserId: record.actorUserId,
        tokenUsed: record.tokenUsed,
        executor: "system",
      },
    });
    const current = (await this.store.get(record.id)) ?? record;
    return toView(current, await this.store.listSteps(record.id));
  }

  /**
   * Refuses to share a control session with a running Agent. The same user's
   * HTTP MCP lease used to reuse it (it reuses the operator's console session
   * on purpose), so an MCP client and the Agent drove one device together
   * and the Agent never paused. Take over or cancel the run first.
   */
  async isDrivenByAgent(controlSessionId: string): Promise<boolean> {
    return (await this.store.findRunningBySession(controlSessionId)) !== null;
  }

  async assertNotDrivingSession(controlSessionId: string): Promise<void> {
    const run = await this.store.findRunningBySession(controlSessionId);
    if (!run) return;
    throw new PlatformError(
      "CONTROL_SESSION_ACTIVE",
      `设备正被 Agent 任务 ${run.id} 使用；先接管（POST /api/v1/agent/runs/${run.id}/takeover）或中止它`,
      409,
      false,
      { agentRunId: run.id, instanceId: run.instanceId },
    );
  }

  /**
   * Waits until the run has stopped and its control session is gone: only
   * one live session per device is allowed, so acquiring any earlier is
   * refused with CONTROL_SESSION_ACTIVE (what LAN returned before this).
   */
  private async waitForHandBack(record: AgentRunRecord): Promise<void> {
    const { timeoutMs, intervalMs } = this.takeoverWait;
    const sleep =
      this.takeoverWait.sleep ??
      ((ms: number) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const current = await this.store.get(record.id);
      const stopped = current === null || current.status !== "running";
      if (stopped && !(await this.occupancy.isHumanHolding(record.instanceId)))
        return;
      if (Date.now() >= deadline)
        throw new PlatformError(
          "LIFECYCLE_CONFLICT",
          "Agent 正在结束当前一步，设备还没交回，请稍后重试接管",
          409,
          true,
          { agentRunId: record.id, instanceId: record.instanceId },
        );
      await sleep(intervalMs);
    }
  }

  async execute(
    id: string,
    deps: {
      llm: LlmTurn;
      context: ToolContext;
      actorLabel?: string;
      correlationId?: string;
    },
  ): Promise<AgentRunView> {
    const record = await this.store.get(id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "Agent 任务不存在", 404);
    if (record.cancelRequested || record.status === "cancelled") {
      const timestamp = nowIso();
      const cancelled = await this.store.update({
        ...record,
        status: "cancelled",
        finishedAt: record.finishedAt ?? timestamp,
        updatedAt: timestamp,
      });
      return toView(cancelled, await this.store.listSteps(id));
    }
    if (record.status !== "queued" && record.status !== "running")
      throw new PlatformError(
        "VALIDATION_FAILED",
        "任务不在排队或执行状态",
        409,
      );
    const running: AgentRunRecord =
      record.status === "running"
        ? record
        : {
            ...record,
            status: "running",
            startedAt: nowIso(),
            updatedAt: nowIso(),
          };
    if (record.status !== "running") await this.store.update(running);
    const result = await runAgentLoop({
      instanceId: record.instanceId,
      goal: record.goal,
      llm: deps.llm,
      context: deps.context,
      occupancy: this.occupancy,
      excludeControlSessionId: running.controlSessionId ?? undefined,
      allowDestructive: record.allowDestructive,
      maxSteps: record.maxSteps,
      maxDurationMs: record.maxDurationMs,
      tokenBudget: record.tokenBudget,
      vision: record.vision,
      watchers: record.watchers,
      onStep: async (step) => {
        await this.store.appendStep(snapshotToRecord(id, step));
      },
      isCancelled: async () => {
        const current = await this.store.get(id);
        return current?.cancelRequested === true;
      },
      isTakeoverRequested: async () => {
        const current = await this.store.get(id);
        return current?.takeoverRequested === true;
      },
    });
    const finished = applyResult(running, result);
    await this.store.update(finished);
    await this.audit.record({
      actorId: record.actorUserId,
      actorLabel: deps.actorLabel ?? record.actorUserId,
      action: "agent.run.finished",
      targetId: id,
      correlationId: deps.correlationId ?? id,
      metadata: {
        instanceId: record.instanceId,
        tokenUsed: result.tokenUsed,
        status: result.status,
        executor: "system",
      },
    });
    return toView(finished, await this.store.listSteps(id));
  }

  async materialize(input: {
    id: string;
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
  }): Promise<MaterializeAgentRunResult> {
    requireAgentRun(input.actorPermissions);
    if (!this.scripts)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "脚本仓库尚未启用",
        503,
        false,
        { feature: "automation.scripts" },
      );
    const record = await this.store.get(input.id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "Agent 任务不存在", 404);
    if (record.status !== "succeeded")
      throw new PlatformError(
        "VALIDATION_FAILED",
        "只能把成功的任务固化为脚本",
        409,
      );
    const steps = await this.store.listSteps(record.id);
    let materialized;
    try {
      materialized = materializeAgentTrajectory({
        name: record.goal.slice(0, 128),
        goal: record.goal,
        steps: steps.map((step) => ({
          toolName: step.toolName,
          input: step.inputJson,
          output: step.outputJson,
          resultSummary: step.resultSummary,
          status: step.status,
        })),
        watchers: record.watchers,
      });
    } catch (error) {
      throw new PlatformError(
        "VALIDATION_FAILED",
        error instanceof Error ? error.message : "轨迹无法固化为脚本",
        400,
      );
    }
    if (record.materializedScriptId) {
      return {
        script: await this.scripts.get(record.materializedScriptId),
        coordinateStepIds: materialized.coordinateStepIds,
      };
    }
    const script = await this.scripts.create({
      actorUserId: input.actorUserId,
      ownerUserId: input.actorUserId,
      actorPermissions: input.actorPermissions,
      definition: materialized.definition,
      audit: {
        actorLabel: input.actorLabel,
        correlationId: input.correlationId,
      },
    });
    await this.store.update({
      ...record,
      materializedScriptId: script.id,
      updatedAt: nowIso(),
    });
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "agent.run.materialized",
      targetId: record.id,
      correlationId: input.correlationId,
      metadata: {
        instanceId: record.instanceId,
        scriptId: script.id,
        tokenUsed: record.tokenUsed,
        executor: "system",
        coordinateStepIds: materialized.coordinateStepIds,
      },
    });
    return {
      script,
      coordinateStepIds: materialized.coordinateStepIds,
    };
  }
}
