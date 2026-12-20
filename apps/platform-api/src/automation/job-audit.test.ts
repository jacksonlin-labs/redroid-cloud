import { describe, expect, it } from "vitest";

import { PERMISSIONS } from "@redroid/shared";

import { AutomationEngine } from "./engine.js";
import { JOB_AUDIT_ACTIONS, MemoryJobAuditSink } from "./job-audit.js";
import {
  MemoryAutomationScheduleStore,
  MemoryInstanceReadyRunStore,
  MemoryScheduleAuditSink,
  MemoryScheduleOwnerDirectory,
  ScheduleRegistry,
} from "./schedules.js";
import { MemoryAutomationScriptStore, ScriptRegistry } from "./scripts.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";
import type { BatchAction } from "./types.js";

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const ownerUserId = "00000000-0000-4000-8000-0000000000a2";
const contentId = "11111111-1111-4111-8111-111111111111";
const install: BatchAction = { type: "app.install", contentId };
const permissions = [
  PERMISSIONS.AUTOMATION_JOB_RUN,
  PERMISSIONS.CONTROL_APP_INSTALL,
];

const harness = (input?: { fail?: ReadonlySet<string> }) => {
  const occupancy = new MemoryOccupancy();
  const store = new MemoryAutomationStore(occupancy);
  const audit = new MemoryJobAuditSink();
  const failed = input?.fail ?? new Set<string>();
  const engine = new AutomationEngine(
    store,
    occupancy,
    { maxConcurrentJobs: 32, maxDevicesPerHost: 32 },
    {
      async execute(task) {
        if (failed.has(task.instanceId))
          throw Object.assign(
            new Error(`install failed on ${task.instanceId}`),
            { code: "STEP_FAILED", stepId: "app.install" },
          );
      },
    },
    undefined,
    undefined,
    audit,
  );
  return { occupancy, store, engine, audit };
};

const create = (
  engine: AutomationEngine,
  instanceIds: readonly string[],
  extra?: { idempotencyKey?: string; actorLabel?: string },
) =>
  engine.createJob({
    actorUserId,
    ownerUserId,
    actorLabel: extra?.actorLabel ?? "operator",
    correlationId: "cor-t11-fix-1",
    actorPermissions: permissions,
    instanceIds,
    action: install,
    idempotencyKey: extra?.idempotencyKey,
  });

const drain = async (engine: AutomationEngine) => {
  for (let i = 0; i < 100; i += 1) {
    const claimed = await engine.tick();
    if (claimed === 0) return;
  }
  throw new Error("job did not drain");
};

const assertNotSystem = (audit: MemoryJobAuditSink) => {
  expect(audit.events.length).toBeGreaterThan(0);
  expect(audit.events.map((event) => String(event.actorType))).not.toContain(
    "system",
  );
  expect(JSON.stringify(audit.events).includes('"actorType":"system"')).toBe(
    false,
  );
};

describe("T11-fix-1 job audit", () => {
  it("writes one created audit whose actor_type is not system", async () => {
    const { engine, audit } = harness();
    const job = await create(engine, ["instance-01"]);
    const created = audit.events.filter(
      (event) => event.action === JOB_AUDIT_ACTIONS.created,
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      actorType: "user",
      actorId: actorUserId,
      actorLabel: "operator",
      targetType: "automation_job",
      targetId: job.id,
      result: "succeeded",
      metadata: expect.objectContaining({
        trigger: "manual",
        actionType: "app.install",
        ownerUserId,
      }),
    });
    expect(created[0]?.metadata).not.toHaveProperty("executor");
    assertNotSystem(audit);

    await create(engine, ["instance-01"], { idempotencyKey: "same-key" });
    await create(engine, ["instance-01"], { idempotencyKey: "same-key" });
    expect(
      audit.events.filter(
        (event) => event.action === JOB_AUDIT_ACTIONS.created,
      ),
    ).toHaveLength(2);
  });

  it("writes one cancelled audit whose actor_type is not system", async () => {
    const { engine, audit } = harness();
    const job = await create(engine, ["instance-01", "instance-02"]);
    await engine.cancelJob(job.id, actorUserId, {
      actorLabel: "operator",
      correlationId: "cor-cancel",
    });
    const cancelled = audit.events.filter(
      (event) => event.action === JOB_AUDIT_ACTIONS.cancelled,
    );
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toMatchObject({
      actorType: "user",
      actorId: actorUserId,
      actorLabel: "operator",
      targetType: "automation_job",
      targetId: job.id,
      result: "canceled",
    });
    const taskRuns = audit.events.filter(
      (event) => event.action === JOB_AUDIT_ACTIONS.taskRunFinished,
    );
    expect(taskRuns).toHaveLength(2);
    expect(
      taskRuns.every((event) => event.metadata.status === "cancelled"),
    ).toBe(true);
    assertNotSystem(audit);
  });

  it("writes one retry-failed audit whose actor_type is not system", async () => {
    const failed = new Set(["instance-01"]);
    const { engine, audit } = harness({ fail: failed });
    const job = await create(engine, ["instance-01", "instance-02"]);
    await drain(engine);
    failed.clear();
    await engine.retryFailed(job.id, actorUserId, {
      actorLabel: "operator",
      correlationId: "cor-retry",
    });
    const retried = audit.events.filter(
      (event) => event.action === JOB_AUDIT_ACTIONS.retryFailed,
    );
    expect(retried).toHaveLength(1);
    expect(retried[0]).toMatchObject({
      actorType: "user",
      actorId: actorUserId,
      actorLabel: "operator",
      targetType: "automation_job",
      targetId: job.id,
      metadata: expect.objectContaining({
        retriedInstanceIds: ["instance-01"],
      }),
    });
    assertNotSystem(audit);
  });

  it("writes one task_run finished audit with step count, failed step id, and error code", async () => {
    const { engine, audit } = harness({ fail: new Set(["instance-01"]) });
    const job = await create(engine, ["instance-01"]);
    await drain(engine);
    const finished = audit.events.filter(
      (event) => event.action === JOB_AUDIT_ACTIONS.taskRunFinished,
    );
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({
      actorType: "user",
      actorId: actorUserId,
      actorLabel: "operator",
      targetType: "automation_task_run",
      result: "failed",
      metadata: expect.objectContaining({
        jobId: job.id,
        instanceId: "instance-01",
        status: "failed",
        // The failed step is recorded with its reason (T11-fix-3), so one step ran.
        stepCount: 1,
        failedStepId: "app.install",
        errorCode: "STEP_FAILED",
        executor: "system",
      }),
    });
    expect(String(finished[0]?.actorType)).not.toBe("system");
    assertNotSystem(audit);
  });

  it("uses the owner as actor when a cron schedule fires a job", async () => {
    const occupancy = new MemoryOccupancy();
    const jobs = new MemoryAutomationStore(occupancy);
    const jobAudit = new MemoryJobAuditSink();
    const owners = new MemoryScheduleOwnerDirectory();
    owners.set({
      id: ownerUserId,
      username: "owner",
      status: "active",
      permissions: [PERMISSIONS.AUTOMATION_JOB_RUN],
    });
    const scripts = new ScriptRegistry(new MemoryAutomationScriptStore());
    const created = await scripts.create({
      actorUserId: ownerUserId,
      ownerUserId,
      actorPermissions: [
        PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
        PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
      ],
      definition: {
        name: "wait-a-bit",
        params: [],
        steps: [{ id: "s1", type: "wait.delay", ms: 1 }],
      },
    });
    await scripts.publish({
      scriptId: created.id,
      version: 1,
      actorUserId: ownerUserId,
      actorPermissions: [PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH],
    });
    const store = new MemoryAutomationScheduleStore();
    const at = (now: Date) =>
      new ScheduleRegistry(
        store,
        scripts,
        jobs,
        owners,
        new MemoryScheduleAuditSink(),
        new MemoryInstanceReadyRunStore(),
        async (jobId) => (await jobs.getJob(jobId))?.status ?? null,
        () => now,
        jobAudit,
      );
    const schedules = at(new Date("2026-09-20T03:59:00.000Z"));
    await schedules.create({
      actorUserId: ownerUserId,
      actorPermissions: [
        PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE,
        PERMISSIONS.AUTOMATION_JOB_RUN,
      ],
      scriptId: created.id,
      trigger: "cron",
      cron: "0 12 * * *",
      timeZone: "Asia/Shanghai",
      instanceIds: ["instance-1"],
    });
    await at(new Date("2026-09-20T04:00:00.000Z")).tick();
    const createdEvents = jobAudit.events.filter(
      (event) => event.action === JOB_AUDIT_ACTIONS.created,
    );
    expect(createdEvents).toHaveLength(1);
    expect(createdEvents[0]).toMatchObject({
      actorType: "user",
      actorId: ownerUserId,
      actorLabel: "owner",
      metadata: expect.objectContaining({
        trigger: "schedule",
        executor: "system",
      }),
    });
    expect(String(createdEvents[0]?.actorType)).not.toBe("system");
    const queued = await jobs.listJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.actorUserId).toBe(ownerUserId);
    expect(queued[0]?.ownerUserId).toBe(ownerUserId);
  });
});
