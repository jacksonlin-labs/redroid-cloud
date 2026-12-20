import { describe, expect, it } from "vitest";

import { PERMISSIONS } from "@redroid/shared";

import { AutomationEngine } from "./engine.js";
import {
  MemoryAutomationScheduleStore,
  MemoryInstanceReadyRunStore,
  MemoryScheduleAuditSink,
  MemoryScheduleOwnerDirectory,
  ScheduleRegistry,
} from "./schedules.js";
import { MemoryAutomationScriptStore, ScriptRegistry } from "./scripts.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";

const ownerId = "00000000-0000-4000-8000-0000000000a1";
const actorPermissions = [
  PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE,
  PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
  PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
  PERMISSIONS.AUTOMATION_JOB_RUN,
];

const delayDefinition = {
  name: "wait-a-bit",
  params: [],
  steps: [{ id: "s1", type: "wait.delay", ms: 1 }],
};

const harness = async () => {
  const scriptStore = new MemoryAutomationScriptStore();
  const scripts = new ScriptRegistry(scriptStore);
  const occupancy = new MemoryOccupancy();
  const jobs = new MemoryAutomationStore(occupancy);
  const engine = new AutomationEngine(jobs, occupancy);
  const owners = new MemoryScheduleOwnerDirectory();
  owners.set({
    id: ownerId,
    username: "owner",
    status: "active",
    permissions: [PERMISSIONS.AUTOMATION_JOB_RUN],
  });
  const audit = new MemoryScheduleAuditSink();
  const readyRuns = new MemoryInstanceReadyRunStore();
  const store = new MemoryAutomationScheduleStore();
  const at = (now: Date) =>
    new ScheduleRegistry(
      store,
      scripts,
      jobs,
      owners,
      audit,
      readyRuns,
      async (jobId) => (await jobs.getJob(jobId))?.status ?? null,
      () => now,
    );
  const schedules = at(new Date("2026-09-20T03:59:00.000Z"));
  const created = await scripts.create({
    actorUserId: ownerId,
    ownerUserId: ownerId,
    actorPermissions,
    definition: delayDefinition,
  });
  await scripts.publish({
    scriptId: created.id,
    version: 1,
    actorUserId: ownerId,
    actorPermissions,
  });
  return { schedules, at, jobs, engine, owners, audit, created };
};

describe("T15 schedule triggers", () => {
  it("suspends a due cron schedule when the owner loses job-run permission, writes audit, and does not enqueue", async () => {
    const { schedules, at, jobs, owners, audit, created } = await harness();
    const schedule = await schedules.create({
      actorUserId: ownerId,
      actorPermissions,
      scriptId: created.id,
      trigger: "cron",
      cron: "0 12 * * *",
      timeZone: "Asia/Shanghai",
      instanceIds: ["instance-1"],
    });
    expect(schedule.status).toBe("active");
    expect(schedule.nextRunAt).toBe("2026-09-20T04:00:00.000Z");

    owners.set({
      id: ownerId,
      username: "owner",
      status: "active",
      permissions: [],
    });
    const due = at(new Date("2026-09-20T04:00:00.000Z"));
    await due.tick();
    const after = await due.get(schedule.id);
    expect(after.status).toBe("suspended");
    expect(await jobs.listJobs()).toHaveLength(0);
    expect(
      audit.events.filter(
        (event) => event.action !== "automation.schedule.created",
      ),
    ).toEqual([
      expect.objectContaining({
        action: "automation.schedule.suspended",
        actorId: ownerId,
        actorLabel: "owner",
        targetId: schedule.id,
        metadata: expect.objectContaining({ reason: "owner_deprivileged" }),
      }),
    ]);
  });

  it("runs the preset script when an instance becomes ready and exposes the job on the instance", async () => {
    const { schedules, at, jobs, engine, created } = await harness();
    // The first tick after the upgrade: what is already there is not new.
    await schedules.markInstancesSeen(["old-phone"]);
    await schedules.create({
      actorUserId: ownerId,
      actorPermissions,
      scriptId: created.id,
      trigger: "instance.ready",
      timeZone: "UTC",
    });
    await at(new Date("2026-09-20T04:00:00.000Z")).markInstancesSeen([
      "old-phone",
      "new-phone",
    ]);
    expect(await schedules.handleInstanceReady("old-phone")).toBe(0);
    const fired = await schedules.handleInstanceReady("new-phone");
    expect(fired).toBe(1);
    const run = await schedules.getInstanceReadyRun("new-phone");
    expect(run).toMatchObject({
      instanceId: "new-phone",
      scriptId: created.id,
      jobStatus: "queued",
    });
    expect(run?.jobId).toEqual(expect.any(String));
    await engine.tick();
    const after = await schedules.getInstanceReadyRun("new-phone");
    expect(after?.jobStatus).toBe("succeeded");
    expect((await jobs.listJobs())[0]?.actorUserId).toBe(ownerId);
    expect(await schedules.handleInstanceReady("new-phone")).toBe(0);
  });

  it("does not fire on instances that existed before the schedule, or outside its instanceIds", async () => {
    // LAN before T15-fix-1: creating a ready schedule ran it at once on every
    // instance already available, whoever's they were.
    const { schedules, at, jobs, created } = await harness();
    await schedules.markInstancesSeen(["baseline-phone"]);
    await at(new Date("2026-09-20T03:58:00.000Z")).markInstancesSeen([
      "earlier-phone",
    ]);
    await schedules.create({
      actorUserId: ownerId,
      actorPermissions,
      scriptId: created.id,
      trigger: "instance.ready",
      timeZone: "UTC",
      instanceIds: ["wanted-phone"],
    });
    await at(new Date("2026-09-20T04:00:00.000Z")).markInstancesSeen([
      "wanted-phone",
      "other-phone",
    ]);
    for (const id of ["baseline-phone", "earlier-phone", "other-phone"])
      expect(await schedules.handleInstanceReady(id)).toBe(0);
    expect(await schedules.handleInstanceReady("wanted-phone")).toBe(1);
    expect(await jobs.listJobs()).toHaveLength(1);
  });

  it("audits create and delete, and lists the active schedules that pin a script", async () => {
    const { schedules, audit, created } = await harness();
    const schedule = await schedules.create({
      actorUserId: ownerId,
      actorPermissions,
      scriptId: created.id,
      trigger: "cron",
      cron: "0 12 * * *",
      timeZone: "Asia/Shanghai",
      instanceIds: ["ins-a"],
      audit: { actorLabel: "owner", correlationId: "cor_create" },
    });
    expect(
      (await schedules.activeForScript(created.id)).map((item) => item.id),
    ).toEqual([schedule.id]);
    await schedules.delete(schedule.id, actorPermissions, {
      actorUserId: ownerId,
      audit: { actorLabel: "owner", correlationId: "cor_delete" },
    });
    expect(await schedules.activeForScript(created.id)).toEqual([]);
    expect(audit.events).toEqual([
      expect.objectContaining({
        action: "automation.schedule.created",
        actorId: ownerId,
        actorLabel: "owner",
        targetId: schedule.id,
        correlationId: "cor_create",
        metadata: expect.objectContaining({
          scriptId: created.id,
          trigger: "cron",
          cron: "0 12 * * *",
          timeZone: "Asia/Shanghai",
          instanceIds: ["ins-a"],
        }),
      }),
      expect.objectContaining({
        action: "automation.schedule.deleted",
        targetId: schedule.id,
        correlationId: "cor_delete",
      }),
    ]);
  });
});
