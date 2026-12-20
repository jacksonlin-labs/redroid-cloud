import { randomUUID } from "node:crypto";

import { PERMISSIONS } from "@redroid/shared";
import { beforeAll, describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import type { AuthUser } from "../auth/model.js";
import { AuthService } from "../auth/service.js";
import { MemoryOccupancy } from "./store.js";
import { MemoryAgentModelConfigStore } from "./model-configs.js";
import {
  AgentRunRegistry,
  MemoryAgentRunAuditSink,
  MemoryAgentRunStore,
} from "./agent-runs.js";
import { MemoryAutomationScriptStore, ScriptRegistry } from "./scripts.js";

const password = "correct horse battery staple";
const modelId = randomUUID();

const operator: AuthUser = {
  id: randomUUID(),
  username: "t19-operator",
  email: "t19-operator@example.invalid",
  nickname: "Agent 操作员",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["developer"],
  permissions: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.AGENT_RUN,
    PERMISSIONS.AGENT_RUN_VIEW,
  ],
};

const viewer: AuthUser = {
  id: randomUUID(),
  username: "t19-viewer",
  email: "t19-viewer@example.invalid",
  nickname: "只读",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["auditor"],
  permissions: [PERMISSIONS.DASHBOARD_VIEW],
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
  const models = new MemoryAgentModelConfigStore();
  const timestamp = new Date().toISOString();
  await models.insert({
    id: modelId,
    ownerUserId: operator.id,
    name: "opus",
    provider: "anthropic",
    modelId: "claude-opus-5",
    endpoint: null,
    apiKeyCiphertext: "ciphertext-not-plaintext",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const audit = new MemoryAgentRunAuditSink();
  const logs: unknown[] = [];
  const occupancy = new MemoryOccupancy();
  const registry = new AgentRunRegistry(
    new MemoryAgentRunStore(),
    models,
    audit,
    occupancy,
    {
      acquire: async ({ instanceId }) => occupancy.occupy(instanceId),
    },
    new ScriptRegistry(new MemoryAutomationScriptStore()),
  );
  let executeCalls = 0;
  const originalExecute = registry.execute.bind(registry);
  registry.execute = (async (id, deps) => {
    executeCalls += 1;
    return originalExecute(id, deps);
  }) as AgentRunRegistry["execute"];
  const app = createPlatformApp({
    authService: new AuthService(repository, {
      idleTtlMs: 30 * 60_000,
      absoluteTtlMs: 8 * 60 * 60_000,
      loginRateLimitWindowMs: 15 * 60_000,
      loginRateLimitMaxAttempts: 5,
      loginRateLimitBlockMs: 15 * 60_000,
    }),
    operations: repository,
    agentRunRegistry: registry,
    allowedOrigins: ["https://platform.test"],
    allowedHosts: ["platform.test"],
    requestLog: (entry) => logs.push(entry),
  });
  return { app, audit, logs, executeCalls: () => executeCalls };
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

describe("T19 agent run HTTP", () => {
  it("queues a run and returns steps without credentials", async () => {
    const { app, audit, logs, executeCalls } = await harness();
    const session = await login(app, operator.username);
    const created = await app.request(
      "https://platform.test/api/v1/agent/runs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrfToken,
        },
        body: JSON.stringify({
          instanceId: "ins-1",
          modelConfigId: modelId,
          goal: "打开设置，把语言改成英文",
          maxSteps: 8,
        }),
      },
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      data: { id: string; status: string; steps: unknown[] };
    };
    expect(createdBody.data.status).toBe("queued");
    expect(createdBody.data.steps).toEqual([]);
    expect(executeCalls()).toBe(0);
    expect(JSON.stringify(createdBody)).not.toMatch(/sk-|apiKey|ciphertext/i);

    const fetched = await app.request(
      `https://platform.test/api/v1/agent/runs/${createdBody.data.id}`,
      {
        headers: {
          Host: "platform.test",
          Cookie: session.cookie,
        },
      },
    );
    expect(fetched.status).toBe(200);
    const fetchedBody = await fetched.json();
    expect(JSON.stringify(fetchedBody)).not.toMatch(/sk-|apiKey|ciphertext/i);
    expect(JSON.stringify(audit.events)).not.toMatch(/sk-|apiKey/i);
    expect(JSON.stringify(logs)).not.toMatch(/sk-ant/i);

    const viewerSession = await login(app, viewer.username);
    const denied = await app.request(
      "https://platform.test/api/v1/agent/runs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: viewerSession.cookie,
          "X-CSRF-Token": viewerSession.csrfToken,
        },
        body: JSON.stringify({
          instanceId: "ins-1",
          modelConfigId: modelId,
          goal: "打开设置",
        }),
      },
    );
    expect(denied.status).toBe(403);
  });
});

describe("T20 agent run observability HTTP", () => {
  it("lists runs, cancels a queued run, and takeovers without leaking credentials", async () => {
    const { app, audit, logs } = await harness();
    const session = await login(app, operator.username);
    const created = await app.request(
      "https://platform.test/api/v1/agent/runs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrfToken,
        },
        body: JSON.stringify({
          instanceId: "ins-1",
          modelConfigId: modelId,
          goal: "打开设置",
          maxSteps: 4,
        }),
      },
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { data: { id: string } };

    const listed = await app.request(
      "https://platform.test/api/v1/agent/runs",
      {
        headers: {
          Host: "platform.test",
          Cookie: session.cookie,
        },
      },
    );
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as {
      data: { runs: Array<{ id: string; instanceId: string }> };
    };
    expect(
      listedBody.data.runs.some((row) => row.id === createdBody.data.id),
    ).toBe(true);

    const takeover = await app.request(
      `https://platform.test/api/v1/agent/runs/${createdBody.data.id}/takeover`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrfToken,
        },
        body: "{}",
      },
    );
    expect(takeover.status).toBe(200);

    const cancelled = await app.request(
      `https://platform.test/api/v1/agent/runs/${createdBody.data.id}/cancel`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrfToken,
        },
        body: "{}",
      },
    );
    expect(cancelled.status).toBe(200);
    const cancelledBody = (await cancelled.json()) as {
      data: { status: string; steps: unknown[] };
    };
    expect(cancelledBody.data.status).toBe("cancelled");
    expect(JSON.stringify(cancelledBody)).not.toMatch(/sk-|apiKey|ciphertext/i);
    expect(JSON.stringify(audit.events)).not.toMatch(/sk-|apiKey/i);
    expect(JSON.stringify(logs)).not.toMatch(/sk-ant/i);
    expect(
      audit.events.some((event) => event.action === "agent.run.takeover"),
    ).toBe(true);
    expect(
      audit.events.some((event) => event.action === "agent.run.cancelled"),
    ).toBe(true);
    expect(audit.events.every((event) => event.actorId === operator.id)).toBe(
      true,
    );
  });
});

describe("T21 agent run materialize HTTP", () => {
  it("rejects materializing a queued run", async () => {
    const { app } = await harness();
    const session = await login(app, operator.username);
    const created = await app.request(
      "https://platform.test/api/v1/agent/runs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrfToken,
        },
        body: JSON.stringify({
          instanceId: "ins-1",
          modelConfigId: modelId,
          goal: "打开设置",
        }),
      },
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { data: { id: string } };
    const materialized = await app.request(
      `https://platform.test/api/v1/agent/runs/${createdBody.data.id}/materialize`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrfToken,
        },
        body: "{}",
      },
    );
    expect(materialized.status).toBe(409);
  });
});

describe("T27 agent run HTTP enqueue only", () => {
  it("does not execute the loop from POST /api/v1/agent/runs", async () => {
    const { app, logs, executeCalls } = await harness();
    const session = await login(app, operator.username);
    const created = await app.request(
      "https://platform.test/api/v1/agent/runs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrfToken,
        },
        body: JSON.stringify({
          instanceId: "ins-1",
          modelConfigId: modelId,
          goal: "打开设置",
          maxSteps: 4,
        }),
      },
    );
    expect(created.status).toBe(201);
    const body = (await created.json()) as { data: { status: string } };
    expect(body.data.status).toBe("queued");
    expect(executeCalls()).toBe(0);
    expect(JSON.stringify(logs)).not.toMatch(/sk-ant/i);
  });
});
