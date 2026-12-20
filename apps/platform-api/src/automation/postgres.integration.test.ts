import { randomBytes, randomUUID } from "node:crypto";

import type { ScriptDefinition } from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { hashOpaqueSecret } from "../auth/crypto.js";
import { PostgresAuthRepository } from "../db/postgres-auth-repository.js";
import {
  PostgresAgentRunAuditSink,
  PostgresAgentRunStore,
  type AgentRunRecord,
  type AgentStepRecord,
} from "./agent-runs.js";
import { PostgresArtifactStore, type ArtifactRecord } from "./artifacts.js";
import { PostgresConfigAuditSink } from "./config-audit.js";
import { PostgresContentStore } from "./contents.js";
import { PostgresAutomationCatalog } from "./catalog.js";
import { PostgresJobAuditSink } from "./job-audit.js";
import { jsonbParameter } from "./json-value.js";
import {
  PostgresAgentModelConfigStore,
  PostgresModelConfigAuditSink,
  type AgentModelConfigRecord,
} from "./model-configs.js";
import {
  PostgresAutomationStore,
  PostgresOccupancy,
} from "./postgres-store.js";
import {
  PostgresAutomationScheduleStore,
  PostgresInstanceReadyRunStore,
  PostgresScheduleAuditSink,
  PostgresScheduleOwnerDirectory,
  type ScheduleRecord,
} from "./schedules.js";
import { PostgresAutomationScriptStore } from "./scripts.js";
import {
  encryptWebhookSecret,
  PostgresWebhookAuditSink,
  PostgresWebhookStore,
  WebhookDispatcher,
  type WebhookRecord,
} from "./webhooks.js";

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
const credentialSecret = "t27-fix-1-webhook-credential-secret";
const definition: ScriptDefinition = {
  name: "wait-a-bit",
  params: [],
  steps: [{ id: "s1", type: "wait.delay", ms: 1 }],
};

const stamp = "2026-09-23T00:00:00.000Z";

suite("automation postgres storage", () => {
  it("runs every postgres method, including agent claim, on a real database", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    // The same construction as server.ts and worker.ts: the client is also
    // handed to drizzle, which replaces the jsonb serializer. A bare
    // postgres() client passes tests that production then fails.
    const sql = PostgresAuthRepository.connect(databaseUrl).client;
    const userId = randomUUID();
    const sessionId = randomUUID();
    const bindingId = randomUUID();
    const instanceId = `instance-${randomUUID()}`;
    try {
      await sql`
        TRUNCATE TABLE
          agent_steps,
          agent_runs,
          automation_webhook_deliveries,
          automation_instance_ready_runs,
          automation_step_runs,
          automation_artifacts,
          automation_task_runs,
          automation_jobs,
          automation_schedules,
          automation_script_versions,
          automation_scripts,
          automation_webhooks,
          agent_model_configs,
          control_session_records,
          device_capability_observations,
          device_bindings,
          web_sessions,
          platform_audit_events,
          audit_outbox,
          users
        RESTART IDENTITY CASCADE
      `;
      await sql`
        INSERT INTO users (id, username, email, password_hash)
        VALUES (
          ${userId},
          ${`t27-${userId.slice(0, 8)}`},
          ${`${userId}@example.invalid`},
          'not-a-login'
        )
      `;
      await sql`
        INSERT INTO web_sessions (
          id, token_hash, user_id, authz_version, csrf_secret_hash,
          recent_authentication_at, idle_expires_at, absolute_expires_at
        )
        VALUES (
          ${randomUUID()},
          ${randomBytes(32).toString("hex")},
          ${userId},
          1,
          ${randomBytes(32).toString("hex")},
          now(),
          now() + interval '30 minutes',
          now() + interval '8 hours'
        )
      `;
      await sql`
        INSERT INTO device_bindings (
          id, controller_instance_id, logical_serial, adb_serial,
          binding_status
        )
        VALUES (
          ${bindingId},
          ${instanceId},
          ${`logical-${bindingId.slice(0, 8)}`},
          ${`adb-${bindingId}`},
          'active'
        )
      `;
      await sql`
        INSERT INTO control_session_records (
          id, user_id, web_session_id, device_binding_id, mode, status
        )
        SELECT ${sessionId}, ${userId}, id, ${bindingId}, 'control', 'active'
        FROM web_sessions
        WHERE user_id = ${userId}
      `;

      const occupancy = new PostgresOccupancy(sql);
      expect(await occupancy.isHumanHolding(instanceId)).toBe(true);
      expect(
        await occupancy.isHumanHolding(instanceId, {
          excludeControlSessionId: sessionId,
        }),
      ).toBe(false);
      expect(await occupancy.isHumanHolding("missing-instance")).toBe(false);

      const catalog = new PostgresAutomationCatalog(sql);
      expect(await catalog.resolve([])).toEqual([]);
      expect(await catalog.resolve([instanceId, "missing-instance"])).toEqual([
        {
          instanceId,
          hostId: process.env.REDROID_CLOUD_HOST_ID?.trim() || "local",
        },
      ]);
      expect(await catalog.capability(instanceId, "screenshot")).toBe(
        "unknown",
      );
      await sql`
        INSERT INTO device_capability_observations (
          device_binding_id, capability, state, source, observed_at
        )
        VALUES (${bindingId}, 'screenshot', 'supported', 'controller', now())
      `;
      expect(await catalog.capability(instanceId, "screenshot")).toBe(
        "supported",
      );
      expect(await catalog.capability("missing-instance", "screenshot")).toBe(
        "unknown",
      );

      const scripts = new PostgresAutomationScriptStore(sql);
      const script = await scripts.insertScript({
        name: "wait-a-bit",
        description: "integration",
        ownerUserId: userId,
        createdByUserId: userId,
      });
      const version = await scripts.insertVersion({
        scriptId: script.id,
        version: 1,
        definition,
        createdByUserId: userId,
      });
      const published = await scripts.publishVersion(script.id, 1);
      expect(published?.publishedAt).toEqual(expect.any(String));
      const touched = await scripts.touchScript(script.id);
      expect(touched?.id).toBe(script.id);
      expect(await scripts.getScript(script.id)).toMatchObject({
        name: "wait-a-bit",
      });
      expect(await scripts.listScripts()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: script.id })]),
      );
      expect(await scripts.listVersions(script.id)).toEqual([
        expect.objectContaining({ id: version.id, version: 1 }),
      ]);

      const models = new PostgresAgentModelConfigStore(sql);
      const model = await models.insert(modelRecord(userId, "opus"));
      const spareModel = await models.insert(modelRecord(userId, "spare"));
      expect(await models.get(model.id)).toMatchObject({ name: "opus" });
      const renamed = await models.update({ ...model, name: "opus-renamed" });
      expect(renamed.name).toBe("opus-renamed");
      expect((await models.list()).map((item) => item.id)).toEqual(
        expect.arrayContaining([model.id, spareModel.id]),
      );
      expect(await models.delete(spareModel.id)).toBe(true);
      expect(await models.get(spareModel.id)).toBeNull();

      const jobs = new PostgresAutomationStore(sql);
      const limits = { maxConcurrentJobs: 8, maxDevicesPerHost: 4 };
      const parentJob = await jobs.enqueue({
        actorUserId: userId,
        ownerUserId: userId,
        idempotencyKey: `parent-${userId}`,
        action: { type: "screenshot.capture" },
        targets: [{ instanceId, hostId: "host-a" }],
      });
      expect(parentJob.actionJson).toMatchObject({
        hostByInstance: { [instanceId]: "host-a" },
      });
      expect(
        await jobs.findByIdempotency(userId, `parent-${userId}`),
      ).toMatchObject({ id: parentJob.id });
      expect(await jobs.findByIdempotency(userId, "missing")).toBeNull();
      const [parentTask] = await jobs.listTasks(parentJob.id);
      if (!parentTask) throw new Error("parent task missing");
      expect(await jobs.getJob(parentJob.id)).toMatchObject({
        id: parentJob.id,
        status: "queued",
      });
      expect(await jobs.getJob(randomUUID())).toBeNull();
      expect(await jobs.listJobs()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: parentJob.id })]),
      );
      expect(
        await jobs.isHumanHolding(instanceId, {
          excludeControlSessionId: sessionId,
        }),
      ).toBe(false);

      const runs = new PostgresAgentRunStore(sql);
      const nested = await runs.insert(
        agentRun(userId, model.id, {
          createdAt: "2026-09-23T00:00:00.000Z",
          parentTaskRunId: parentTask.id,
          goal: "nested",
        }),
      );
      const queued = await runs.insert(
        agentRun(userId, model.id, {
          createdAt: "2026-09-23T00:00:01.000Z",
          goal: "open settings",
        }),
      );
      const claimed = await runs.claimQueued();
      expect(claimed).toMatchObject({ id: queued.id, status: "running" });
      expect(await runs.get(nested.id)).toMatchObject({ status: "queued" });
      expect(await runs.claimQueued()).toBeNull();

      const step = agentStep(queued.id, 1);
      await runs.appendStep(step);
      expect(await runs.listSteps(queued.id)).toEqual([
        expect.objectContaining({ id: step.id, sequence: 1 }),
      ]);
      const replaced = agentStep(queued.id, 1);
      await runs.replaceSteps(queued.id, [replaced]);
      expect(await runs.listSteps(queued.id)).toEqual([
        expect.objectContaining({ id: replaced.id }),
      ]);
      const finished = await runs.update({
        ...queued,
        status: "succeeded",
        tokenUsed: 3,
        materializedScriptId: script.id,
        controlSessionId: sessionId,
        startedAt: claimed?.startedAt ?? stamp,
        finishedAt: stamp,
        updatedAt: stamp,
      });
      expect(finished).toMatchObject({
        status: "succeeded",
        materializedScriptId: script.id,
        controlSessionId: sessionId,
      });
      const cancelling = await runs.insert(
        agentRun(userId, model.id, { goal: "cancel me" }),
      );
      const cancelled = await runs.update({
        ...cancelling,
        status: "cancelled",
        cancelRequested: true,
        finishedAt: stamp,
        updatedAt: stamp,
      });
      expect(cancelled).toMatchObject({
        status: "cancelled",
        cancelRequested: true,
      });
      expect((await runs.list()).map((item) => item.id)).toEqual(
        expect.arrayContaining([queued.id, nested.id, cancelling.id]),
      );

      // T20-fix-1: a takeover pauses a queued run in the same statement,
      // flags a running one, and update() never clears the flag.
      const takeQueued = await runs.insert(
        agentRun(userId, model.id, { goal: "take me over" }),
      );
      expect(await runs.requestTakeover(takeQueued.id)).toBe("paused");
      expect(await runs.get(takeQueued.id)).toMatchObject({
        status: "paused",
        takeoverRequested: true,
      });
      expect((await runs.get(takeQueued.id))?.finishedAt).not.toBeNull();
      const takeRunning = await runs.insert(
        agentRun(userId, model.id, {
          goal: "stop at the next check",
          status: "running",
          controlSessionId: sessionId,
        }),
      );
      expect((await runs.findRunningBySession(sessionId))?.id).toBe(
        takeRunning.id,
      );
      expect(await runs.findRunningBySession(randomUUID())).toBeNull();
      expect(await runs.requestTakeover(takeRunning.id)).toBe("running");
      await runs.update({ ...takeRunning, tokenUsed: 7, updatedAt: stamp });
      expect(await runs.get(takeRunning.id)).toMatchObject({
        status: "running",
        tokenUsed: 7,
        takeoverRequested: true,
      });
      expect(await runs.requestTakeover(cancelling.id)).toBeNull();
      await runs.update({
        ...takeRunning,
        status: "paused",
        finishedAt: stamp,
        updatedAt: stamp,
      });

      const claimedTask = await jobs.claim(limits);
      expect(claimedTask).toMatchObject({
        id: parentTask.id,
        status: "running",
        hostId: "host-a",
      });
      expect(await jobs.runningLease(instanceId)).toMatchObject({
        id: parentTask.id,
      });
      const stepRun = await jobs.insertStep({
        taskRunId: parentTask.id,
        stepId: "s1",
        sequence: 1,
      });
      expect(await jobs.listSteps(parentTask.id)).toEqual([
        expect.objectContaining({ id: stepRun.id }),
      ]);
      const succeededTask = await jobs.succeedTask(parentTask.id);
      expect(succeededTask.status).toBe("succeeded");
      expect(await jobs.runningLease(instanceId)).toBeNull();
      const refreshed = await jobs.refreshJob(parentJob.id);
      expect(refreshed.status).toBe("succeeded");

      const retryJob = await jobs.enqueue({
        actorUserId: userId,
        ownerUserId: userId,
        action: { type: "screenshot.capture" },
        targets: [{ instanceId: "instance-retry", hostId: "host-b" }],
      });
      const retryClaimed = await jobs.claim(limits);
      if (!retryClaimed) throw new Error("retry task was not claimed");
      const failed = await jobs.failTask(retryClaimed.id, "DEVICE_BUSY");
      expect(failed).toMatchObject({
        status: "failed",
        errorCode: "DEVICE_BUSY",
      });
      const retried = await jobs.retryFailed(retryJob.id);
      expect(retried).toEqual([
        expect.objectContaining({
          instanceId: "instance-retry",
          attempt: 2,
          status: "queued",
        }),
      ]);
      const retriedTask = retried[0];
      if (!retriedTask) throw new Error("retried task missing");
      expect((await jobs.cancelTask(retriedTask.id)).status).toBe("cancelled");

      const cancelJob = await jobs.enqueue({
        actorUserId: userId,
        ownerUserId: userId,
        action: { type: "screenshot.capture" },
        targets: [{ instanceId: "instance-cancel", hostId: "host-c" }],
      });
      const snapshot = await jobs.queueSnapshot();
      expect(snapshot.depth).toBe(1);
      expect(snapshot.globalRunning).toBeGreaterThanOrEqual(1);
      const cancelClaimed = await jobs.claim(limits);
      if (!cancelClaimed || cancelClaimed.jobId !== cancelJob.id)
        throw new Error("cancel task was not claimed");
      expect((await jobs.cancelTask(cancelClaimed.id)).status).toBe(
        "cancelled",
      );

      const schedules = new PostgresAutomationScheduleStore(sql);
      const cron = await schedules.insert(
        scheduleRecord(userId, script.id, version.id, {
          trigger: "cron",
          cron: "*/5 * * * *",
          nextRunAt: "2026-09-23T00:00:00.000Z",
        }),
      );
      const ready = await schedules.insert(
        scheduleRecord(userId, script.id, version.id, {
          trigger: "instance.ready",
          cron: "-",
          nextRunAt: null,
          instanceIds: [instanceId],
        }),
      );
      expect(await schedules.get(cron.id)).toMatchObject({ id: cron.id });
      expect((await schedules.list()).map((item) => item.id)).toEqual(
        expect.arrayContaining([cron.id, ready.id]),
      );
      expect(
        (await schedules.listDueCron(new Date("2026-09-23T01:00:00.000Z"))).map(
          (item) => item.id,
        ),
      ).toContain(cron.id);
      expect(
        (await schedules.listInstanceReady()).map((item) => item.id),
      ).toContain(ready.id);
      await schedules.updateAfterFire(
        cron.id,
        "2026-09-24T00:00:00.000Z",
        new Date("2026-09-23T01:00:00.000Z"),
      );
      expect(
        await schedules.listDueCron(new Date("2026-09-23T02:00:00.000Z")),
      ).toEqual([]);
      expect(
        (
          await schedules.suspend(
            ready.id,
            new Date("2026-09-23T01:00:00.000Z"),
          )
        )?.status,
      ).toBe("suspended");
      expect(await schedules.listInstanceReady()).toEqual([]);
      const disposable = await schedules.insert(
        scheduleRecord(userId, script.id, version.id, {
          trigger: "cron",
          cron: "0 0 * * *",
          nextRunAt: null,
        }),
      );
      expect(await schedules.delete(disposable.id)).toBe(true);
      expect(await schedules.delete(disposable.id)).toBe(false);
      expect(await schedules.get(disposable.id)).toBeNull();

      const readyRuns = new PostgresInstanceReadyRunStore(sql);
      expect(
        await readyRuns.insert({
          instanceId,
          scheduleId: cron.id,
          jobId: parentJob.id,
        }),
      ).toBe(true);
      expect(
        await readyRuns.insert({
          instanceId,
          scheduleId: cron.id,
          jobId: parentJob.id,
        }),
      ).toBe(false);
      expect(await readyRuns.has(instanceId, cron.id)).toBe(true);
      expect(await readyRuns.get(instanceId)).toMatchObject({
        instanceId,
        scheduleId: cron.id,
        jobId: parentJob.id,
      });

      const owners = new PostgresScheduleOwnerDirectory(sql);
      expect(await owners.getOwner(userId)).toMatchObject({
        id: userId,
        permissions: [],
      });
      expect(await owners.getOwner(randomUUID())).toBeNull();

      const artifacts = new PostgresArtifactStore(sql);
      const artifact = await artifacts.insert(
        artifactRecord(parentJob.id, parentTask.id, {
          expiresAt: "2026-09-22T00:00:00.000Z",
        }),
      );
      const kept = await artifacts.insert(
        artifactRecord(parentJob.id, parentTask.id, {
          expiresAt: "2026-09-24T00:00:00.000Z",
        }),
      );
      expect(await artifacts.get(artifact.id)).toMatchObject({
        id: artifact.id,
      });
      // drizzle's timestamptz parser hands back Postgres text; the store must
      // return ISO, or string comparisons call a fresh artifact expired.
      expect((await artifacts.get(kept.id))?.expiresAt).toBe(
        "2026-09-24T00:00:00.000Z",
      );
      expect(
        (await artifacts.listByJob(parentJob.id)).map((item) => item.id),
      ).toEqual(expect.arrayContaining([artifact.id, kept.id]));
      expect(
        (
          await artifacts.listPurgeable(new Date("2026-09-23T00:00:00.000Z"))
        ).map((item) => item.id),
      ).toEqual([artifact.id]);
      await artifacts.markPurged([artifact.id]);
      expect(
        await artifacts.listPurgeable(new Date("2026-09-23T00:00:00.000Z")),
      ).toEqual([]);

      const webhooks = new PostgresWebhookStore(sql);
      const webhook = await webhooks.insert(
        webhookRecord(userId, credentialSecret),
      );
      expect(await webhooks.get(webhook.id)).toMatchObject({ id: webhook.id });
      expect((await webhooks.list()).map((item) => item.id)).toContain(
        webhook.id,
      );
      let clock = new Date("2026-09-23T00:00:00.000Z");
      let statusCode = 503;
      const dispatcher = new WebhookDispatcher(webhooks, {
        credentialSecret,
        now: () => clock,
        maxAttempts: 3,
        lookup: async () => [{ address: "8.8.8.8", family: 4 }],
        fetch: async () => ({ status: statusCode }),
      });
      const openJob = await jobs.enqueue({
        actorUserId: userId,
        ownerUserId: userId,
        action: { type: "screenshot.capture" },
        targets: [{ instanceId: "instance-open", hostId: "host-d" }],
      });
      expect(await dispatcher.enqueueJob(openJob)).toBe(0);
      expect(await dispatcher.enqueueJob(refreshed)).toBe(1);
      expect(await dispatcher.enqueueJob(refreshed)).toBe(0);
      const [queuedDelivery] = await webhooks.listDueDeliveries(clock, 10);
      if (!queuedDelivery) throw new Error("webhook delivery was not queued");
      expect(queuedDelivery).toMatchObject({ status: "pending", attempt: 0 });
      expect(await dispatcher.tick()).toBe(0);
      const [waiting] = await webhooks.listDueDeliveries(
        new Date("2026-09-23T00:00:00.000Z"),
        10,
      );
      expect(waiting).toBeUndefined();
      const [retrying] = await sql<
        Array<{ status: string; attempt: number; last_error: string | null }>
      >`
        SELECT status, attempt, last_error
        FROM automation_webhook_deliveries
        WHERE id = ${queuedDelivery.id}
      `;
      expect(retrying).toMatchObject({ status: "pending", attempt: 1 });
      expect(retrying?.last_error).toContain("503");
      clock = new Date("2026-09-23T00:10:00.000Z");
      statusCode = 204;
      expect(await dispatcher.tick()).toBe(1);
      const [delivered] = await sql<Array<{ status: string }>>`
        SELECT status FROM automation_webhook_deliveries WHERE id = ${queuedDelivery.id}
      `;
      expect(delivered?.status).toBe("delivered");
      const spareWebhook = await webhooks.insert(
        webhookRecord(userId, credentialSecret),
      );
      expect(await webhooks.delete(spareWebhook.id)).toBe(true);
      expect(await webhooks.get(spareWebhook.id)).toBeNull();

      const correlationId = randomUUID();
      await new PostgresJobAuditSink(sql, "worker").record({
        actorType: "user",
        actorId: userId,
        actorLabel: "t27",
        action: "automation.job.created",
        targetType: "automation_job",
        targetId: parentJob.id,
        result: "succeeded",
        correlationId,
        metadata: { jobId: parentJob.id },
      });
      await new PostgresAgentRunAuditSink(sql, "worker").record({
        actorId: userId,
        actorLabel: "t27",
        action: "agent.run.created",
        targetId: queued.id,
        correlationId,
        metadata: { runId: queued.id },
      });
      await new PostgresScheduleAuditSink(sql, "api").record({
        actorId: userId,
        actorLabel: "t27",
        action: "automation.schedule.created",
        targetId: cron.id,
        correlationId,
        metadata: { scheduleId: cron.id },
      });
      await new PostgresModelConfigAuditSink(sql).record({
        actorId: userId,
        actorLabel: "t27",
        action: "agent.model.created",
        targetId: model.id,
        correlationId,
        metadata: { modelConfigId: model.id },
      });
      await new PostgresWebhookAuditSink(sql).record({
        actorId: userId,
        actorLabel: "t27",
        action: "automation.webhook.created",
        targetId: webhook.id,
        correlationId,
        metadata: { webhookId: webhook.id },
      });
      const [audits] = await sql<Array<{ n: number }>>`
        SELECT count(*)::int AS n
        FROM platform_audit_events
        WHERE correlation_id = ${correlationId}
      `;
      const [outbox] = await sql<Array<{ n: number }>>`
        SELECT count(*)::int AS n
        FROM audit_outbox
        WHERE payload_json ->> 'correlationId' = ${correlationId}
      `;
      expect(Number(audits?.n)).toBe(5);
      expect(Number(outbox?.n)).toBe(5);
    } finally {
      await sql.end();
    }
  });
});

const modelRecord = (
  ownerUserId: string,
  name: string,
): AgentModelConfigRecord => ({
  id: randomUUID(),
  ownerUserId,
  name,
  provider: "anthropic",
  modelId: "claude-opus-5",
  endpoint: null,
  apiKeyCiphertext: "ciphertext-not-plaintext",
  createdAt: stamp,
  updatedAt: stamp,
});

const agentRun = (
  actorUserId: string,
  modelConfigId: string,
  overrides: Partial<AgentRunRecord>,
): AgentRunRecord => ({
  id: randomUUID(),
  jobId: null,
  modelConfigId,
  actorUserId,
  instanceId: "instance-agent",
  goal: "open settings",
  status: "queued",
  allowDestructive: false,
  maxSteps: 4,
  maxDurationMs: 60_000,
  tokenBudget: 1000,
  tokenUsed: 0,
  vision: false,
  cancelRequested: false,
  takeoverRequested: false,
  watchers: [],
  materializedScriptId: null,
  controlSessionId: null,
  parentTaskRunId: null,
  startedAt: null,
  finishedAt: null,
  createdAt: stamp,
  updatedAt: stamp,
  ...overrides,
});

const agentStep = (runId: string, sequence: number): AgentStepRecord => ({
  id: randomUUID(),
  runId,
  sequence,
  toolName: "click_element",
  inputJson: { text: "设置" },
  outputJson: { ok: true },
  status: "succeeded",
  errorMessage: null,
  thinkingSummary: null,
  resultSummary: "clicked",
  screenshotRef: null,
  createdAt: stamp,
  updatedAt: stamp,
});

const scheduleRecord = (
  ownerUserId: string,
  scriptId: string,
  scriptVersionId: string,
  overrides: Partial<ScheduleRecord>,
): ScheduleRecord => ({
  id: randomUUID(),
  scriptId,
  scriptVersionId,
  trigger: "cron",
  cron: "*/5 * * * *",
  timeZone: "UTC",
  instanceIds: [],
  ownerUserId,
  status: "active",
  nextRunAt: stamp,
  createdAt: stamp,
  updatedAt: stamp,
  ...overrides,
});

const artifactRecord = (
  jobId: string,
  taskRunId: string,
  overrides: Partial<ArtifactRecord>,
): ArtifactRecord => ({
  id: randomUUID(),
  jobId,
  taskRunId,
  kind: "screenshot",
  fileName: "screen.png",
  contentType: "image/png",
  sizeBytes: 3,
  storageKey: `artifacts/${randomUUID()}`,
  expiresAt: stamp,
  createdAt: stamp,
  ...overrides,
});

const webhookRecord = (ownerUserId: string, secret: string): WebhookRecord => ({
  id: randomUUID(),
  ownerUserId,
  url: "https://hooks.example.com/redroid",
  secretHash: hashOpaqueSecret("webhook-secret"),
  secretCiphertext: encryptWebhookSecret("webhook-secret", secret),
  events: ["job.succeeded"],
  createdAt: stamp,
  updatedAt: stamp,
});

suite("production postgres client", () => {
  it("rejects sql.json(object) on the production client and accepts jsonbParameter", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const sql = PostgresAuthRepository.connect(databaseUrl).client;
    try {
      const value = { hostByInstance: { a: "host-a" }, n: 1 };
      await expect(
        sql`SELECT ${sql.json(value)}::jsonb AS v`,
      ).rejects.toThrow();
      const [row] = await sql<Array<{ v: unknown; kind: string }>>`
        SELECT ${jsonbParameter(sql, value)}::jsonb AS v,
          jsonb_typeof(${jsonbParameter(sql, value)}::jsonb) AS kind
      `;
      expect(row?.kind).toBe("object");
      expect(row?.v).toEqual(value);
    } finally {
      await sql.end();
    }
  });
});

suite("automation contents on postgres", () => {
  it("inserts, reads, lists, expires and deletes content rows", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const sql = PostgresAuthRepository.connect(databaseUrl).client;
    const userId = randomUUID();
    try {
      await sql`
        INSERT INTO users (id, username, email, password_hash)
        VALUES (${userId}, ${`t11-${userId.slice(0, 8)}`},
          ${`${userId}@example.invalid`}, 'not-a-login')
      `;
      const store = new PostgresContentStore(sql);
      const live = {
        id: randomUUID(),
        ownerUserId: userId,
        kind: "apk" as const,
        fileName: "测试.apk",
        sizeBytes: 3_000_000_000,
        sha256: "a".repeat(64),
        storageKey: "",
        expiresAt: "2099-01-01T00:00:00.000Z",
        createdAt: "2026-09-24T00:00:00.000Z",
      };
      live.storageKey = live.id;
      const stale = {
        ...live,
        id: randomUUID(),
        kind: "file" as const,
        expiresAt: "2026-09-24T01:00:00.000Z",
        createdAt: "2026-09-23T00:00:00.000Z",
      };
      stale.storageKey = stale.id;
      await store.insert(live);
      await store.insert(stale);
      // bigint above 2^31 survives the round trip (APKs can exceed 2 GiB).
      expect(await store.get(live.id)).toEqual(live);
      expect(
        (await store.listByOwner(userId)).map((record) => record.id),
      ).toEqual([live.id, stale.id]);
      expect(
        (await store.listExpired(new Date("2026-09-25T00:00:00.000Z"))).map(
          (record) => record.id,
        ),
      ).toContain(stale.id);
      await store.delete(stale.id);
      expect(await store.get(stale.id)).toBeNull();
      await store.delete(live.id);
    } finally {
      await sql`DELETE FROM automation_contents WHERE owner_user_id = ${userId}`;
      await sql`DELETE FROM users WHERE id = ${userId}`;
      await sql.end();
    }
  });
});

suite("instances seen for instance.ready", () => {
  it("stamps the first batch as pre-existing and later instances with the tick time", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const sql = PostgresAuthRepository.connect(databaseUrl).client;
    try {
      await sql`TRUNCATE TABLE automation_instances_seen`;
      const store = new PostgresInstanceReadyRunStore(sql);
      await store.markSeen(
        ["ins-a", "ins-b"],
        new Date("2026-09-24T00:00:00Z"),
      );
      await store.markSeen(
        ["ins-a", "ins-c"],
        new Date("2026-09-24T01:00:00Z"),
      );
      await store.markSeen([], new Date("2026-09-24T02:00:00Z"));
      const since = "2026-09-24T00:30:00.000Z";
      expect(await store.seenAfter("ins-a", since)).toBe(false);
      expect(await store.seenAfter("ins-b", since)).toBe(false);
      expect(await store.seenAfter("ins-c", since)).toBe(true);
      expect(await store.seenAfter("ins-c", "2026-09-24T01:00:00.000Z")).toBe(
        false,
      );
      expect(await store.seenAfter("ins-unknown", since)).toBe(false);
    } finally {
      await sql`TRUNCATE TABLE automation_instances_seen`;
      await sql.end();
    }
  });
});

suite("T36 script delete and configuration audit on postgres", () => {
  it("soft-deletes a script once and writes config and job audit rows with their source", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const sql = PostgresAuthRepository.connect(databaseUrl).client;
    const userId = randomUUID();
    try {
      await sql`
        INSERT INTO users (id, username, email, password_hash)
        VALUES (${userId}, ${`t36-${userId.slice(0, 8)}`},
          ${`${userId}@example.invalid`}, 'not-a-login')
      `;
      const store = new PostgresAutomationScriptStore(sql);
      const script = await store.insertScript({
        name: "t36",
        description: null,
        ownerUserId: userId,
        createdByUserId: userId,
      });
      expect(await store.softDeleteScript(script.id)).toBe(true);
      expect(await store.getScript(script.id)).toBeNull();
      expect(await store.softDeleteScript(script.id)).toBe(false);

      const correlationId = `cor_t36_${randomUUID()}`;
      await new PostgresConfigAuditSink(sql).record({
        actorId: userId,
        actorLabel: "t36",
        action: "automation.script.deleted",
        targetType: "automation_script",
        targetId: script.id,
        correlationId,
        metadata: { name: "t36" },
      });
      await new PostgresJobAuditSink(sql, "api").record({
        actorType: "user",
        actorId: userId,
        actorLabel: "t36",
        action: "automation.job.created",
        targetType: "automation_job",
        targetId: randomUUID(),
        result: "succeeded",
        correlationId,
        metadata: {},
      });
      const rows = await sql<
        Array<{ action: string; source: string; target_type: string }>
      >`
        SELECT action, source, target_type FROM platform_audit_events
        WHERE correlation_id = ${correlationId} ORDER BY action
      `;
      expect(rows).toEqual([
        {
          action: "automation.job.created",
          source: "api",
          target_type: "automation_job",
        },
        {
          action: "automation.script.deleted",
          source: "api",
          target_type: "automation_script",
        },
      ]);
    } finally {
      await sql`DELETE FROM automation_script_versions WHERE created_by_user_id = ${userId}`;
      await sql`DELETE FROM automation_scripts WHERE owner_user_id = ${userId}`;
      await sql`DELETE FROM users WHERE id = ${userId}`;
      await sql.end();
    }
  });
});
