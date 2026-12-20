import { randomUUID } from "node:crypto";

import { PERMISSIONS, apiErrorSchema } from "@redroid/shared";
import { beforeAll, describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import type { AuthUser } from "../auth/model.js";
import { AuthService } from "../auth/service.js";
import {
  MemoryAgentModelConfigStore,
  MemoryModelConfigAuditSink,
  ModelConfigRegistry,
} from "./model-configs.js";

const password = "correct horse battery staple";
const apiKey = "sk-ant-test-PLAINTEXT-KEY-LEAK-PROBE-9f3c";
const secret = "t17-agent-credential-secret-key!!!!";

const admin: AuthUser = {
  id: randomUUID(),
  username: "t17-admin",
  email: "t17-admin@example.invalid",
  nickname: "模型管理员",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["super_admin"],
  permissions: [PERMISSIONS.DASHBOARD_VIEW, PERMISSIONS.AGENT_MODEL_MANAGE],
};

const viewer: AuthUser = {
  id: randomUUID(),
  username: "t17-viewer",
  email: "t17-viewer@example.invalid",
  nickname: "只读",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["developer"],
  permissions: [PERMISSIONS.DASHBOARD_VIEW],
};

const runner: AuthUser = {
  id: randomUUID(),
  username: "t17-runner",
  email: "t17-runner@example.invalid",
  nickname: "Agent 使用者",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["developer"],
  permissions: [PERMISSIONS.AGENT_RUN],
};

beforeAll(async () => {
  admin.passwordHash = await hashPassword(password);
  viewer.passwordHash = await hashPassword(password);
  runner.passwordHash = await hashPassword(password);
});

const cookiePair = (setCookie: string): string =>
  setCookie.split(";", 1)[0] ?? "";

const harness = () => {
  const repository = new MemoryAuthRepository(
    [
      {
        ...admin,
        roles: [...admin.roles],
        permissions: [...admin.permissions],
      },
      {
        ...viewer,
        roles: [...viewer.roles],
        permissions: [...viewer.permissions],
      },
      {
        ...runner,
        roles: [...runner.roles],
        permissions: [...runner.permissions],
      },
    ],
    [],
  );
  const store = new MemoryAgentModelConfigStore();
  const audit = new MemoryModelConfigAuditSink();
  const logs: unknown[] = [];
  const app = createPlatformApp({
    authService: new AuthService(repository, {
      idleTtlMs: 30 * 60_000,
      absoluteTtlMs: 8 * 60 * 60_000,
      loginRateLimitWindowMs: 15 * 60_000,
      loginRateLimitMaxAttempts: 5,
      loginRateLimitBlockMs: 15 * 60_000,
    }),
    operations: repository,
    modelConfigRegistry: new ModelConfigRegistry(store, audit, secret),
    allowedOrigins: ["https://platform.test"],
    allowedHosts: ["platform.test"],
    requestLog: (entry) => logs.push(entry),
  });
  return { app, audit, logs, store };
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
  const body = (await response.json()) as {
    data: { csrfToken: string };
  };
  return {
    cookie: cookiePair(response.headers.get("set-cookie") ?? ""),
    csrfToken: body.data.csrfToken,
  };
};

describe("T17 agent model config HTTP", () => {
  it("keeps the plaintext key out of GET bodies, audit records, and logs after a failed write", async () => {
    const { app, audit, logs } = harness();
    const chunks: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((
      chunk: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      chunks.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
      );
      return (
        originalWrite as (
          chunk: string | Uint8Array,
          ...args: unknown[]
        ) => boolean
      )(chunk, ...rest);
    }) as typeof process.stdout.write;
    try {
      const session = await login(app, admin.username);
      const headers = {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
        Cookie: session.cookie,
        "X-CSRF-Token": session.csrfToken,
      };
      const created = await app.request(
        "https://platform.test/api/v1/agent/model-configs",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "opus",
            provider: "anthropic",
            modelId: "claude-opus-5",
            apiKey,
          }),
        },
      );
      expect(created.status).toBe(201);
      const createdBody = await created.json();
      expect(JSON.stringify(createdBody)).not.toContain(apiKey);
      expect(createdBody).toMatchObject({
        data: { apiKeyMask: "********9f3c", provider: "anthropic" },
      });
      expect(createdBody.data).not.toHaveProperty("apiKey");

      const listed = await app.request(
        "https://platform.test/api/v1/agent/model-configs",
        { headers: { Host: "platform.test", Cookie: session.cookie } },
      );
      expect(listed.status).toBe(200);
      const listedBody = await listed.json();
      expect(JSON.stringify(listedBody)).not.toContain(apiKey);
      const id = (listedBody as { data: { configs: Array<{ id: string }> } })
        .data.configs[0]?.id;
      expect(id).toBeTruthy();

      const fetched = await app.request(
        `https://platform.test/api/v1/agent/model-configs/${id}`,
        { headers: { Host: "platform.test", Cookie: session.cookie } },
      );
      expect(fetched.status).toBe(200);
      expect(JSON.stringify(await fetched.json())).not.toContain(apiKey);

      const failed = await app.request(
        "https://platform.test/api/v1/agent/model-configs",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "broken",
            provider: "openai-compatible",
            modelId: "gpt-test",
            apiKey,
          }),
        },
      );
      expect(failed.status).toBe(400);
      const failedBody = apiErrorSchema.parse(await failed.json());
      expect(failedBody.error.code).toBe("VALIDATION_FAILED");
      expect(JSON.stringify(failedBody)).not.toContain(apiKey);

      expect(JSON.stringify(audit.events)).not.toContain(apiKey);
      expect(JSON.stringify(logs)).not.toContain(apiKey);
      expect(chunks.join("")).not.toContain(apiKey);
    } finally {
      process.stdout.write = originalWrite;
    }
  });

  it("rejects callers without agent:model:manage", async () => {
    const { app } = harness();
    const session = await login(app, viewer.username);
    const denied = await app.request(
      "https://platform.test/api/v1/agent/model-configs",
      { headers: { Host: "platform.test", Cookie: session.cookie } },
    );
    expect(denied.status).toBe(403);
  });

  it("lets agent:run pick a model by name without seeing endpoint or key", async () => {
    const { app } = harness();
    const adminSession = await login(app, admin.username);
    const created = await app.request(
      "https://platform.test/api/v1/agent/model-configs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: adminSession.cookie,
          "X-CSRF-Token": adminSession.csrfToken,
        },
        body: JSON.stringify({
          name: "flash",
          provider: "openai-compatible",
          modelId: "deepseek/deepseek-v4.1-flash",
          endpoint: "https://llm.example.invalid/v1",
          apiKey,
        }),
      },
    );
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { data: { id: string } }).data.id;

    const session = await login(app, runner.username);
    const models = await app.request(
      "https://platform.test/api/v1/agent/models",
      { headers: { Host: "platform.test", Cookie: session.cookie } },
    );
    expect(models.status).toBe(200);
    const body = (await models.json()) as { data: unknown };
    expect(body.data).toEqual({
      models: [{ id, name: "flash", modelId: "deepseek/deepseek-v4.1-flash" }],
    });
    const text = JSON.stringify(body);
    expect(text).not.toContain("llm.example.invalid");
    expect(text).not.toContain("9f3c");

    // The full configs stay agent:model:manage.
    const configs = await app.request(
      "https://platform.test/api/v1/agent/model-configs",
      { headers: { Host: "platform.test", Cookie: session.cookie } },
    );
    expect(configs.status).toBe(403);

    const viewerSession = await login(app, viewer.username);
    const denied = await app.request(
      "https://platform.test/api/v1/agent/models",
      { headers: { Host: "platform.test", Cookie: viewerSession.cookie } },
    );
    expect(denied.status).toBe(403);
  });
});
