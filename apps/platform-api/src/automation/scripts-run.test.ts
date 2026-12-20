import { randomUUID } from "node:crypto";

import {
  PERMISSIONS,
  apiErrorSchema,
  automationJobSummarySchema,
  automationJobViewSchema,
} from "@redroid/shared";
import { beforeAll, describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import type { AuthUser } from "../auth/model.js";
import { AuthService } from "../auth/service.js";
import { AutomationEngine } from "./engine.js";
import { MemoryAutomationScriptStore, ScriptRegistry } from "./scripts.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";
import { MemoryJobAuditSink } from "./job-audit.js";

const password = "correct horse battery staple";

const operator: AuthUser = {
  id: randomUUID(),
  username: "t30-operator",
  email: "t30-operator@example.invalid",
  nickname: "脚本操作员",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["developer"],
  permissions: [
    PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
    PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
    PERMISSIONS.AUTOMATION_SCRIPT_VIEW,
    PERMISSIONS.AUTOMATION_JOB_RUN,
    PERMISSIONS.AUTOMATION_JOB_VIEW,
  ],
};

const viewer: AuthUser = {
  id: randomUUID(),
  username: "t30-viewer",
  email: "t30-viewer@example.invalid",
  nickname: "只读",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["auditor"],
  permissions: [
    PERMISSIONS.AUTOMATION_SCRIPT_VIEW,
    PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
    PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
    PERMISSIONS.AUTOMATION_JOB_VIEW,
  ],
};

const delayDefinition = {
  name: "wait-a-bit",
  params: [],
  steps: [{ id: "s1", type: "wait.delay", ms: 1 }],
};

beforeAll(async () => {
  operator.passwordHash = await hashPassword(password);
  viewer.passwordHash = await hashPassword(password);
});

const cookiePair = (setCookie: string): string =>
  setCookie.split(";", 1)[0] ?? "";

const harness = async () => {
  const repository = new MemoryAuthRepository(
    [
      {
        ...operator,
        roles: [...operator.roles],
        permissions: [...operator.permissions],
      },
      {
        ...viewer,
        roles: [...viewer.roles],
        permissions: [...viewer.permissions],
      },
    ],
    [],
  );
  const occupancy = new MemoryOccupancy();
  const jobs = new MemoryAutomationStore(occupancy);
  const audit = new MemoryJobAuditSink();
  const engine = new AutomationEngine(
    jobs,
    occupancy,
    undefined,
    undefined,
    undefined,
    undefined,
    audit,
  );
  const scripts = new ScriptRegistry(new MemoryAutomationScriptStore());
  const app = createPlatformApp({
    authService: new AuthService(repository, {
      idleTtlMs: 30 * 60_000,
      absoluteTtlMs: 8 * 60 * 60_000,
      loginRateLimitWindowMs: 15 * 60_000,
      loginRateLimitMaxAttempts: 5,
      loginRateLimitBlockMs: 15 * 60_000,
    }),
    operations: repository,
    automationEngine: engine,
    scriptRegistry: scripts,
    jobAudit: audit,
    allowedOrigins: ["https://platform.test"],
    allowedHosts: ["platform.test"],
  });
  return { app, scripts, jobs, audit };
};

const login = async (
  app: ReturnType<typeof createPlatformApp>,
  username: string,
) => {
  const response = await app.request(
    "https://platform.test/api/v1/auth/login",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({ account: username, password }),
    },
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { data: { csrfToken: string } };
  return {
    cookie: cookiePair(response.headers.get("set-cookie") ?? ""),
    csrfToken: body.data.csrfToken,
  };
};

const runScript = (
  app: ReturnType<typeof createPlatformApp>,
  scriptId: string,
  session: { cookie: string; csrfToken: string },
  instanceIds: readonly string[],
  idempotencyKey = `t30:${randomUUID()}`,
) =>
  app.request(
    `https://platform.test/api/v1/automation/scripts/${scriptId}/run`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: session.cookie,
        Host: "platform.test",
        Origin: "https://platform.test",
        "X-CSRF-Token": session.csrfToken,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ instanceIds }),
    },
  );

describe("T30 console run script", () => {
  it("creates a script.run job with one task_run per instance", async () => {
    const { app, scripts, jobs } = await harness();
    const created = await scripts.create({
      actorUserId: operator.id,
      ownerUserId: operator.id,
      actorPermissions: operator.permissions,
      definition: delayDefinition,
    });
    await scripts.publish({
      scriptId: created.id,
      version: 1,
      actorUserId: operator.id,
      actorPermissions: operator.permissions,
    });
    const session = await login(app, operator.username);
    const response = await runScript(app, created.id, session, [
      "ins-a",
      "ins-b",
    ]);
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      data: {
        id: string;
        taskRuns: { instanceId: string }[];
      };
    };
    expect(body.data.taskRuns.map((task) => task.instanceId).sort()).toEqual([
      "ins-a",
      "ins-b",
    ]);
    const stored = await jobs.getJob(body.data.id);
    expect(stored?.actionJson.action).toMatchObject({
      type: "script.run",
      scriptId: created.id,
      version: 1,
    });
  });

  it("names the script and counts devices in the job list and detail", async () => {
    const { app, scripts } = await harness();
    const created = await scripts.create({
      actorUserId: operator.id,
      ownerUserId: operator.id,
      actorPermissions: operator.permissions,
      definition: delayDefinition,
    });
    await scripts.publish({
      scriptId: created.id,
      version: 1,
      actorUserId: operator.id,
      actorPermissions: operator.permissions,
    });
    const session = await login(app, operator.username);
    const run = await runScript(app, created.id, session, ["ins-a", "ins-b"]);
    const jobId = ((await run.json()) as { data: { id: string } }).data.id;
    const get = (path: string) =>
      app.request(`https://platform.test${path}`, {
        headers: { Cookie: session.cookie, Host: "platform.test" },
      });

    const list = (await (await get("/api/v1/automation/jobs")).json()) as {
      data: { jobs: Record<string, unknown>[] };
    };
    const summary = automationJobSummarySchema.parse(
      list.data.jobs.find((job) => job.id === jobId),
    );
    expect(summary.action).toBeNull();
    expect(summary.script).toEqual({
      id: created.id,
      version: 1,
      name: "wait-a-bit",
    });
    expect(summary.taskCounts).toEqual({
      queued: 2,
      running: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
    });

    const detail = automationJobViewSchema.parse(
      (
        (await (await get(`/api/v1/automation/jobs/${jobId}`)).json()) as {
          data: unknown;
        }
      ).data,
    );
    expect(detail.script?.name).toBe("wait-a-bit");
    expect(detail.createdAt).toEqual(expect.any(String));
    expect(detail.finishedAt).toBeNull();
  });

  it("returns 403 without automation:job:run", async () => {
    const { app, scripts } = await harness();
    const created = await scripts.create({
      actorUserId: operator.id,
      ownerUserId: operator.id,
      actorPermissions: operator.permissions,
      definition: delayDefinition,
    });
    await scripts.publish({
      scriptId: created.id,
      version: 1,
      actorUserId: operator.id,
      actorPermissions: operator.permissions,
    });
    const session = await login(app, viewer.username);
    const response = await runScript(app, created.id, session, ["ins-a"]);
    expect(response.status).toBe(403);
    const body = apiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe("PERMISSION_DENIED");
  });

  it("refuses an unpublished script and names the script id", async () => {
    const { app, scripts } = await harness();
    const created = await scripts.create({
      actorUserId: operator.id,
      ownerUserId: operator.id,
      actorPermissions: operator.permissions,
      definition: delayDefinition,
    });
    const session = await login(app, operator.username);
    const response = await runScript(app, created.id, session, ["ins-a"]);
    expect(response.status).toBe(400);
    const body = apiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.message).toContain(created.id);
  });
});
