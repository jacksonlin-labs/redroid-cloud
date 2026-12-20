import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { PERMISSIONS } from "@redroid/shared";

import { decryptApiKey } from "./credential-cipher.js";
import {
  MemoryAgentModelConfigStore,
  MemoryModelConfigAuditSink,
  ModelConfigRegistry,
  resolveTenantDefaultModelConfig,
  WorkerModelCredentialVault,
} from "./model-configs.js";

const ownerId = "00000000-0000-4000-8000-0000000000a1";
const secret = "t17-agent-credential-secret-key!!!!";
const apiKey = "sk-ant-test-PLAINTEXT-KEY-LEAK-PROBE-9f3c";
const actorPermissions = [PERMISSIONS.AGENT_MODEL_MANAGE];

const harness = () => {
  const store = new MemoryAgentModelConfigStore();
  const audit = new MemoryModelConfigAuditSink();
  const registry = new ModelConfigRegistry(store, audit, secret);
  const vault = new WorkerModelCredentialVault(store, secret);
  return { store, audit, registry, vault };
};

describe("T17 model config registry", () => {
  it("masks GET views, encrypts at rest, and keeps audit free of the plaintext key", async () => {
    const { store, audit, registry, vault } = harness();
    const created = await registry.create({
      actorUserId: ownerId,
      actorLabel: "admin",
      actorPermissions,
      correlationId: "cor_create",
      name: "opus",
      provider: "anthropic",
      modelId: "claude-opus-5",
      apiKey,
    });
    expect(created.apiKeyMask).toBe("********9f3c");
    expect(JSON.stringify(created)).not.toContain(apiKey);
    expect("apiKey" in created).toBe(false);

    const listed = await registry.list(actorPermissions);
    expect(JSON.stringify(listed)).not.toContain(apiKey);
    const got = await registry.get(created.id, actorPermissions);
    expect(got.apiKeyMask).toBe("********9f3c");
    expect(JSON.stringify(got)).not.toContain(apiKey);

    const stored = store.records.get(created.id);
    expect(stored?.apiKeyCiphertext).toBeTruthy();
    expect(stored?.apiKeyCiphertext).not.toContain(apiKey);
    expect(decryptApiKey(stored?.apiKeyCiphertext ?? "", secret)).toBe(apiKey);

    expect(JSON.stringify(audit.events)).not.toContain(apiKey);
    expect(audit.events.map((event) => event.action)).toEqual([
      "agent.model.created",
    ]);
    expect(audit.events[0]?.metadata).toMatchObject({
      name: "opus",
      provider: "anthropic",
      modelId: "claude-opus-5",
      apiKeyMask: "********9f3c",
    });
    expect(audit.events[0]?.metadata).not.toHaveProperty("apiKey");

    const worker = await vault.decryptForWorker(created.id);
    expect(worker.apiKey).toBe(apiKey);
  });

  it("requires an endpoint for openai-compatible providers and rejects embedded credentials", async () => {
    const { registry } = harness();
    await expect(
      registry.create({
        actorUserId: ownerId,
        actorLabel: "admin",
        actorPermissions,
        correlationId: "cor_missing",
        name: "local",
        provider: "openai-compatible",
        modelId: "gpt-test",
        apiKey,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    await expect(
      registry.create({
        actorUserId: ownerId,
        actorLabel: "admin",
        actorPermissions,
        correlationId: "cor_userinfo",
        name: "local",
        provider: "openai-compatible",
        modelId: "gpt-test",
        endpoint: "https://user:secret@llm.example.invalid/v1",
        apiKey,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED", message: /内嵌凭据/ });
  });

  it("rotates a key on update without returning the new plaintext", async () => {
    const { audit, registry, vault } = harness();
    const created = await registry.create({
      actorUserId: ownerId,
      actorLabel: "admin",
      actorPermissions,
      correlationId: "cor_create",
      name: "opus",
      provider: "anthropic",
      modelId: "claude-opus-5",
      apiKey,
    });
    const rotated = "sk-ant-test-ROTATED-KEY-LEAK-PROBE-ab12";
    const updated = await registry.update({
      id: created.id,
      actorUserId: ownerId,
      actorLabel: "admin",
      actorPermissions,
      correlationId: "cor_update",
      apiKey: rotated,
    });
    expect(updated.apiKeyMask).toBe("********ab12");
    expect(JSON.stringify(updated)).not.toContain(rotated);
    expect(JSON.stringify(audit.events)).not.toContain(rotated);
    expect(await vault.decryptForWorker(created.id)).toMatchObject({
      apiKey: rotated,
    });
  });

  it("keeps decryptApiKey out of the HTTP app module", () => {
    const source = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
    expect(source).not.toContain("decryptApiKey");
    expect(source).not.toContain("WorkerModelCredentialVault");
    expect(source).not.toContain("decryptForWorker");
  });
});

describe("T31 tenant default model config", () => {
  it("picks the oldest owned config and does not rank by cheap model names", async () => {
    const store = new MemoryAgentModelConfigStore();
    await store.insert({
      id: "00000000-0000-4000-8000-0000000000a1",
      ownerUserId: ownerId,
      name: "opus",
      provider: "anthropic",
      modelId: "claude-opus-5",
      endpoint: null,
      apiKeyCiphertext: "cipher-opus",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await store.insert({
      id: "00000000-0000-4000-8000-0000000000a2",
      ownerUserId: ownerId,
      name: "haiku",
      provider: "anthropic",
      modelId: "claude-haiku-4",
      endpoint: null,
      apiKeyCiphertext: "cipher-haiku",
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    await store.insert({
      id: "00000000-0000-4000-8000-0000000000a3",
      ownerUserId: "00000000-0000-4000-8000-0000000000ff",
      name: "other",
      provider: "anthropic",
      modelId: "claude-opus-5",
      endpoint: null,
      apiKeyCiphertext: "cipher-other",
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    });
    expect(
      resolveTenantDefaultModelConfig(await store.list(), ownerId)?.id,
    ).toBe("00000000-0000-4000-8000-0000000000a1");
    expect(
      resolveTenantDefaultModelConfig(
        await store.list(),
        "00000000-0000-4000-8000-0000000000ae",
      ),
    ).toBeNull();
  });
});
