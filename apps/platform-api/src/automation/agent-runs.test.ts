import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "@redroid/shared";
import {
  encodePNG,
  type DeviceLease,
  type DevicePort,
  type ToolContext,
} from "@redroid/mcp-tools";

import { MemoryOccupancy } from "./store.js";
import { MemoryAgentModelConfigStore } from "./model-configs.js";
import {
  AgentRunRegistry,
  MemoryAgentRunAuditSink,
  MemoryAgentRunStore,
} from "./agent-runs.js";
import { MemoryAutomationScriptStore, ScriptRegistry } from "./scripts.js";
import type { LlmAssistantTurn, LlmCompleteInput, LlmTurn } from "./llm.js";

const ownerId = "00000000-0000-4000-8000-0000000000a1";
const modelId = "00000000-0000-4000-8000-0000000000a2";
const actorPermissions = [PERMISSIONS.AGENT_RUN, PERMISSIONS.AGENT_RUN_VIEW];
const instanceId = "ins-1";

const lease: DeviceLease = {
  instanceId,
  displayName: "Pilot",
  controlSessionId: "cs-1",
  endpoint: "127.0.0.1:5555",
  expiresAt: null,
};

const homeXml = `<?xml version='1.0'?><hierarchy rotation="0"><node index="0" text="设置" resource-id="" class="android.widget.Button" package="com.android.settings" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[100,200][300,280]" /></hierarchy>`;

const tinyPng = encodePNG({
  width: 8,
  height: 8,
  pixels: Buffer.alloc(8 * 8 * 4, 255),
});

const fakeDevice = (): DevicePort => ({
  async shell(_endpoint, command) {
    if (command.includes("uiautomator dump")) {
      return { stdout: homeXml, exitCode: 0 };
    }
    if (command.includes("dumpsys window")) {
      return {
        stdout: "mWakefulness=Awake mKeyguardShowing=false\n",
        exitCode: 0,
      };
    }
    return { stdout: "Success", exitCode: 0 };
  },
  async captureScreenshot() {
    return {
      png: tinyPng,
      downloadUrl: "https://bridge.test/shot",
      width: 8,
      height: 8,
    };
  },
});

const contextFor = (device: DevicePort): ToolContext => ({
  platform: {
    listDevices: async () => [],
    lease: async () => {
      throw new Error("agent must not lease");
    },
    release: async () => {
      throw new Error("agent must not release");
    },
    heldLeases: () => [lease],
  },
  device,
  scopes: Object.values(PERMISSIONS),
  audit: () => undefined,
});

class ScriptedLlm implements LlmTurn {
  readonly calls: LlmCompleteInput[] = [];

  constructor(private readonly replies: readonly LlmAssistantTurn[]) {}

  async complete(input: LlmCompleteInput): Promise<LlmAssistantTurn> {
    this.calls.push(input);
    const reply = this.replies[this.calls.length - 1] ?? this.replies.at(-1);
    if (!reply) throw new Error("scripted LLM has no replies");
    return reply;
  }
}

const toolUse = (
  name: string,
  args: Record<string, unknown>,
): LlmAssistantTurn => ({
  stopReason: "tool_use",
  content: [{ type: "tool_use", id: "tu-1", name, input: args }],
  usage: { inputTokens: 40, outputTokens: 10 },
});

const endTurn = (text: string): LlmAssistantTurn => ({
  stopReason: "end_turn",
  content: [{ type: "text", text }],
  usage: { inputTokens: 20, outputTokens: 8 },
});

const harness = async () => {
  const models = new MemoryAgentModelConfigStore();
  const timestamp = new Date().toISOString();
  await models.insert({
    id: modelId,
    ownerUserId: ownerId,
    name: "opus",
    provider: "anthropic",
    modelId: "claude-opus-5",
    endpoint: null,
    apiKeyCiphertext: "ciphertext-not-plaintext",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const store = new MemoryAgentRunStore();
  const audit = new MemoryAgentRunAuditSink();
  const occupancy = new MemoryOccupancy();
  const scripts = new ScriptRegistry(new MemoryAutomationScriptStore());
  const registry = new AgentRunRegistry(
    store,
    models,
    audit,
    occupancy,
    {
      acquire: async ({ instanceId: held }) => occupancy.occupy(held),
    },
    scripts,
    { timeoutMs: 2_000, intervalMs: 1 },
  );
  return { store, audit, models, occupancy, scripts, registry };
};

const queueRun = async (registry: AgentRunRegistry) =>
  registry.create({
    actorUserId: ownerId,
    actorLabel: "operator",
    actorPermissions,
    correlationId: "cor-t20",
    request: {
      instanceId,
      modelConfigId: modelId,
      goal: "打开设置",
      maxSteps: 8,
    },
  });

describe("T19 agent run registry", () => {
  it("queues a run and keeps audit free of credentials", async () => {
    const { audit, registry } = await harness();
    const created = await registry.create({
      actorUserId: ownerId,
      actorLabel: "operator",
      actorPermissions,
      correlationId: "cor-t19",
      request: {
        instanceId: "ins-1",
        modelConfigId: modelId,
        goal: "打开设置，把语言改成英文",
        maxSteps: 8,
      },
    });
    expect(created.status).toBe("queued");
    expect(created.steps).toEqual([]);
    expect(created.instanceId).toBe("ins-1");
    expect(JSON.stringify(audit.events)).not.toMatch(/sk-|apiKey|ciphertext/i);
    const viewed = await registry.get(created.id, actorPermissions);
    expect(viewed.status).toBe("queued");
    expect(viewed.id).toBe(created.id);
  });

  it("rejects create without agent:run", async () => {
    const { registry } = await harness();
    await expect(
      registry.create({
        actorUserId: ownerId,
        actorLabel: "viewer",
        actorPermissions: [PERMISSIONS.AGENT_RUN_VIEW],
        correlationId: "cor-t19",
        request: {
          instanceId: "ins-1",
          modelConfigId: modelId,
          goal: "打开设置",
        },
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});

describe("T20 agent run observability", () => {
  it("appends steps while running so GET can replay mid-flight", async () => {
    const { registry } = await harness();
    const created = await queueRun(registry);
    const inner = new ScriptedLlm([endTurn("done")]);
    let midSteps = 0;
    const executed = await registry.execute(created.id, {
      llm: {
        async complete(request) {
          const mid = await registry.get(created.id, actorPermissions);
          expect(mid.status).toBe("running");
          midSteps = mid.steps.length;
          expect(midSteps).toBeGreaterThan(0);
          expect(mid.steps[0]?.toolName).toBe("ui_dump");
          expect(mid.steps[0]?.resultSummary).toBeTruthy();
          return inner.complete(request);
        },
      },
      context: contextFor(fakeDevice()),
      actorLabel: "operator",
      correlationId: "cor-t20",
    });
    expect(executed.status).toBe("succeeded");
    expect(executed.steps.length).toBeGreaterThanOrEqual(midSteps);
    expect(executed.steps.every((step) => step.sequence >= 0)).toBe(true);
  });

  it("cancels a queued run immediately and a running run cooperatively", async () => {
    const { audit, registry } = await harness();
    const queued = await queueRun(registry);
    const cancelledQueued = await registry.cancel({
      id: queued.id,
      actorUserId: ownerId,
      actorLabel: "operator",
      actorPermissions,
      correlationId: "cor-t20-cancel",
    });
    expect(cancelledQueued.status).toBe("cancelled");

    const running = await queueRun(registry);
    const inner = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }),
      endTurn("should not finish"),
    ]);
    const executed = await registry.execute(running.id, {
      llm: {
        async complete(request) {
          await registry.cancel({
            id: running.id,
            actorUserId: ownerId,
            actorLabel: "operator",
            actorPermissions,
            correlationId: "cor-t20-cancel-live",
          });
          return inner.complete(request);
        },
      },
      context: contextFor(fakeDevice()),
      actorLabel: "operator",
      correlationId: "cor-t20",
    });
    expect(executed.status).toBe("cancelled");
    expect(executed.steps.map((step) => step.toolName)).not.toContain(
      "click_element",
    );
    const cancelAudit = audit.events.filter(
      (event) => event.action === "agent.run.cancelled",
    );
    expect(cancelAudit.length).toBeGreaterThan(0);
    expect(cancelAudit[0]?.actorId).toBe(ownerId);
    expect(cancelAudit[0]?.metadata.executor).toBe("system");
    expect(cancelAudit[0]?.metadata.instanceId).toBe(instanceId);
  });

  it("takeover stops the running loop before the next tool, then hands the device over", async () => {
    // One live control session per device: the human can only acquire once
    // the Agent has stopped and let go (LAN returned CONTROL_SESSION_ACTIVE).
    const { occupancy, registry } = await harness();
    const created = await queueRun(registry);
    const inner = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }),
      endTurn("should not finish"),
    ]);
    let takeover: Promise<unknown> | undefined;
    const executed = await registry.execute(created.id, {
      llm: {
        async complete(request) {
          takeover = registry.takeover({
            id: created.id,
            actorUserId: ownerId,
            actorLabel: "operator",
            actorPermissions,
            correlationId: "cor-t20-takeover",
          });
          // The human does not get the device while the Agent is mid-turn.
          await new Promise((resolve) => setTimeout(resolve, 5));
          expect(await occupancy.isHumanHolding(instanceId)).toBe(false);
          return inner.complete(request);
        },
      },
      context: contextFor(fakeDevice()),
      actorLabel: "operator",
      correlationId: "cor-t20",
    });
    expect(executed.status).toBe("paused");
    expect(executed.steps.map((step) => step.toolName)).not.toContain(
      "click_element",
    );
    await takeover;
    expect(await occupancy.isHumanHolding(instanceId)).toBe(true);
  });

  it("takeover of a queued run pauses it before the worker can claim it", async () => {
    const { occupancy, store, registry } = await harness();
    const created = await queueRun(registry);
    const view = await registry.takeover({
      id: created.id,
      actorUserId: ownerId,
      actorLabel: "operator",
      actorPermissions,
      correlationId: "cor-t20-queued",
    });
    expect(view.status).toBe("paused");
    expect(await store.claimQueued()).toBeNull();
    expect(await occupancy.isHumanHolding(instanceId)).toBe(true);
  });

  it("takeover gives up with a retryable conflict while the Agent keeps the device", async () => {
    const { store, audit, models, occupancy, scripts } = await harness();
    const registry = new AgentRunRegistry(
      store,
      models,
      audit,
      occupancy,
      { acquire: async ({ instanceId: held }) => occupancy.occupy(held) },
      scripts,
      { timeoutMs: 20, intervalMs: 1 },
    );
    const created = await queueRun(registry);
    const running = await store.claimQueued();
    expect(running?.id).toBe(created.id);
    occupancy.occupy(instanceId, "agent-session");
    await expect(
      registry.takeover({
        id: created.id,
        actorUserId: ownerId,
        actorLabel: "operator",
        actorPermissions,
        correlationId: "cor-t20-busy",
      }),
    ).rejects.toMatchObject({
      code: "LIFECYCLE_CONFLICT",
      status: 409,
      retryable: true,
    });
    // The flag stays: a retry after the Agent stops succeeds.
    expect((await store.get(created.id))?.takeoverRequested).toBe(true);
  });

  it("refuses to lend a running Agent's control session to an MCP lease", async () => {
    const { store, registry } = await harness();
    const created = await queueRun(registry);
    const claimed = await store.claimQueued();
    await store.update({ ...claimed!, controlSessionId: "cs-agent" });
    await expect(
      registry.assertNotDrivingSession("cs-agent"),
    ).rejects.toMatchObject({
      code: "CONTROL_SESSION_ACTIVE",
      details: { agentRunId: created.id },
    });
    await expect(
      registry.assertNotDrivingSession("cs-console"),
    ).resolves.toBeUndefined();
    expect(await registry.isDrivenByAgent("cs-agent")).toBe(true);
    expect(await registry.isDrivenByAgent("cs-console")).toBe(false);
  });

  it("records finish audit with initiator, instance, token use, and executor system", async () => {
    const { audit, registry } = await harness();
    const created = await queueRun(registry);
    await registry.execute(created.id, {
      llm: new ScriptedLlm([endTurn("done")]),
      context: contextFor(fakeDevice()),
      actorLabel: "operator",
      correlationId: "cor-t20-finish",
    });
    const finished = audit.events.find(
      (event) => event.action === "agent.run.finished",
    );
    expect(finished?.actorId).toBe(ownerId);
    expect(finished?.metadata.executor).toBe("system");
    expect(finished?.metadata.instanceId).toBe(instanceId);
    expect(finished?.metadata.tokenUsed).toBeGreaterThan(0);
    expect(JSON.stringify(audit.events)).not.toMatch(/sk-|apiKey|ciphertext/i);
    const listed = await registry.list(actorPermissions);
    expect(listed.some((row) => row.id === created.id)).toBe(true);
  });
});

describe("T21 agent run materialize", () => {
  it("saves a successful trajectory as a script draft without calling the LLM", async () => {
    const { audit, registry } = await harness();
    const created = await queueRun(registry);
    const llm = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }),
      endTurn("done"),
    ]);
    await registry.execute(created.id, {
      llm,
      context: contextFor(fakeDevice()),
      actorLabel: "operator",
      correlationId: "cor-t21",
    });
    const llmCalls = llm.calls.length;
    const materialized = await registry.materialize({
      id: created.id,
      actorUserId: ownerId,
      actorLabel: "operator",
      actorPermissions: [
        ...actorPermissions,
        PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
      ],
      correlationId: "cor-t21-mat",
    });
    expect(materialized.script.status).toBe("draft");
    const draftSteps = materialized.script.versions[0]?.definition.steps ?? [];
    expect(
      draftSteps.some(
        (step) =>
          typeof step === "object" &&
          step !== null &&
          "type" in step &&
          step.type === "ui.click",
      ),
    ).toBe(true);
    expect(llm.calls).toHaveLength(llmCalls);
    const event = audit.events.find(
      (item) => item.action === "agent.run.materialized",
    );
    expect(event?.actorId).toBe(ownerId);
    expect(event?.metadata.executor).toBe("system");
    expect(event?.metadata.instanceId).toBe(instanceId);
    expect(event?.metadata.scriptId).toBe(materialized.script.id);
    expect(JSON.stringify(audit.events)).not.toMatch(/sk-|apiKey|ciphertext/i);
    const again = await registry.materialize({
      id: created.id,
      actorUserId: ownerId,
      actorLabel: "operator",
      actorPermissions: [
        ...actorPermissions,
        PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
      ],
      correlationId: "cor-t21-again",
    });
    expect(again.script.id).toBe(materialized.script.id);
  });
});
