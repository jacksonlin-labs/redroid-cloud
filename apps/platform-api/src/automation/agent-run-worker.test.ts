import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "@redroid/shared";
import {
  encodePNG,
  type DevicePort,
  type ToolContext,
} from "@redroid/mcp-tools";

import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import {
  AgentRunRegistry,
  MemoryAgentRunAuditSink,
  MemoryAgentRunStore,
} from "./agent-runs.js";
import {
  AgentRunWorker,
  createPhase3AgentDeviceFactory,
  type AgentControlGateway,
  type AgentDeviceFactory,
} from "./agent-run-worker.js";
import type { LlmAssistantTurn, LlmCompleteInput, LlmTurn } from "./llm.js";
import { MemoryAgentModelConfigStore } from "./model-configs.js";
import { MemoryOccupancy } from "./store.js";

const ownerId = "00000000-0000-4000-8000-0000000000a1";
const modelId = "00000000-0000-4000-8000-0000000000a2";
const actorPermissions = [PERMISSIONS.AGENT_RUN, PERMISSIONS.AGENT_RUN_VIEW];
const instanceId = "ins-1";
const controlSessionId = "00000000-0000-4000-8000-0000000000c1";
const apiKey = "sk-ant-test-WORKER-KEY-LEAK-PROBE-ab12";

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

const contextFor = (
  device: DevicePort,
  sessionId = controlSessionId,
): ToolContext => ({
  platform: {
    listDevices: async () => [],
    lease: async () => {
      throw new Error("agent must not lease");
    },
    release: async () => {
      throw new Error("agent must not release");
    },
    heldLeases: () => [
      {
        instanceId,
        displayName: "Pilot",
        controlSessionId: sessionId,
        endpoint: "127.0.0.1:5555",
        expiresAt: null,
      },
    ],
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

const endTurn = (text: string): LlmAssistantTurn => ({
  stopReason: "end_turn",
  content: [{ type: "text", text }],
  usage: { inputTokens: 20, outputTokens: 8 },
});

const fakeVault = {
  decryptForWorker: async (id: string) => ({
    id,
    provider: "anthropic" as const,
    modelId: "claude-opus-5",
    endpoint: null,
    apiKey,
  }),
};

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
  const registry = new AgentRunRegistry(store, models, audit, occupancy);
  const created = await registry.create({
    actorUserId: ownerId,
    actorLabel: "operator",
    actorPermissions,
    correlationId: "cor-t27",
    request: {
      instanceId,
      modelConfigId: modelId,
      goal: "打开设置",
      maxSteps: 8,
    },
  });
  return { store, audit, occupancy, registry, created };
};

const occupyingFactory = (
  occupancy: MemoryOccupancy,
  sessionId = controlSessionId,
): AgentDeviceFactory => ({
  async open(input) {
    occupancy.occupy(input.instanceId, sessionId);
    return {
      controlSessionId: sessionId,
      actorLabel: "operator",
      context: contextFor(fakeDevice(), sessionId),
      release: async () => {
        occupancy.release(input.instanceId, sessionId);
      },
    };
  },
});

describe("T27 agent run worker", () => {
  it("claims a queued run, runs it, and reaches a terminal status", async () => {
    const { store, audit, occupancy, registry, created } = await harness();
    expect(created.status).toBe("queued");
    const llm = new ScriptedLlm([endTurn("done")]);
    let sawRunning = false;
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: fakeVault,
      devices: occupyingFactory(occupancy),
      createLlm: () => ({
        async complete(request) {
          const mid = await store.get(created.id);
          expect(mid?.status).toBe("running");
          expect(mid?.controlSessionId).toBe(controlSessionId);
          sawRunning = true;
          return llm.complete(request);
        },
      }),
    });
    expect(await worker.tick()).toBe(1);
    const finished = await registry.get(created.id, actorPermissions);
    expect(sawRunning).toBe(true);
    expect(finished.status).toBe("succeeded");
    const finishAudit = audit.events.find(
      (event) => event.action === "agent.run.finished",
    );
    expect(finishAudit?.actorId).toBe(ownerId);
    expect(finishAudit?.metadata.executor).toBe("system");
    expect(JSON.stringify(audit.events)).not.toContain(apiKey);
  });

  it("does not claim when the credential vault is missing", async () => {
    const { store, occupancy, registry, created } = await harness();
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: null,
      devices: occupyingFactory(occupancy),
      createLlm: () => new ScriptedLlm([endTurn("should not run")]),
    });
    expect(await worker.tick()).toBe(0);
    expect((await store.get(created.id))?.status).toBe("queued");
  });

  it("does not claim when the device factory is missing", async () => {
    const { store, registry, created } = await harness();
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: fakeVault,
      devices: null,
      createLlm: () => new ScriptedLlm([endTurn("should not run")]),
    });
    expect(await worker.tick()).toBe(0);
    expect((await store.get(created.id))?.status).toBe("queued");
  });

  it("returns a run to queued when opening the device fails", async () => {
    const { store, occupancy, registry, created } = await harness();
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: fakeVault,
      devices: {
        open: async () => {
          throw new Error("bridge down");
        },
      },
      createLlm: () => new ScriptedLlm([endTurn("should not run")]),
    });
    expect(await worker.tick()).toBe(0);
    const current = await store.get(created.id);
    expect(current?.status).toBe("queued");
    expect(current?.controlSessionId).toBeNull();
    expect(await occupancy.isHumanHolding(instanceId)).toBe(false);
  });

  it("returns a run to queued when decrypting the model key fails", async () => {
    const { store, occupancy, registry, created } = await harness();
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: {
        decryptForWorker: async () => {
          throw new Error("missing key");
        },
      },
      devices: occupyingFactory(occupancy),
      createLlm: () => new ScriptedLlm([endTurn("should not run")]),
    });
    expect(await worker.tick()).toBe(0);
    expect((await store.get(created.id))?.status).toBe("queued");
  });

  it("does not pause when occupancy only holds the agent's session", async () => {
    const { store, occupancy, registry, created } = await harness();
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: fakeVault,
      devices: occupyingFactory(occupancy),
      createLlm: () => new ScriptedLlm([endTurn("done")]),
    });
    await worker.tick();
    expect((await store.get(created.id))?.status).toBe("succeeded");
  });

  it("pauses when another control session is holding the instance", async () => {
    const { store, occupancy, registry, created } = await harness();
    occupancy.occupy(instanceId, "human-cs");
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: fakeVault,
      devices: occupyingFactory(occupancy),
      createLlm: () => new ScriptedLlm([endTurn("should not run")]),
    });
    await worker.tick();
    expect((await store.get(created.id))?.status).toBe("paused");
  });

  it("does not claim a queued run that belongs to a parent script task", async () => {
    const { store, occupancy, registry, created } = await harness();
    const record = await store.get(created.id);
    if (!record) throw new Error("queued run missing");
    await store.update({
      ...record,
      parentTaskRunId: randomUUID(),
    });
    const worker = new AgentRunWorker({
      registry,
      store,
      vault: fakeVault,
      devices: occupyingFactory(occupancy),
      createLlm: () => new ScriptedLlm([endTurn("should not run")]),
    });
    expect(await worker.tick()).toBe(0);
    expect((await store.get(created.id))?.status).toBe("queued");
  });

  it("claims with FOR UPDATE SKIP LOCKED and keeps execute off the HTTP create path", () => {
    const runSource = readFileSync(
      new URL("./agent-runs.ts", import.meta.url),
      "utf8",
    );
    expect(runSource).toContain("FOR UPDATE SKIP LOCKED");
    expect(runSource).toMatch(
      /parent_task_run_id IS NULL[\s\S]*FOR UPDATE SKIP LOCKED/,
    );
    const appSource = readFileSync(
      new URL("../app.ts", import.meta.url),
      "utf8",
    );
    expect(appSource).toMatch(/runs\.create\(/);
    expect(appSource).not.toMatch(/runs\.execute\(/);
    const workerSource = readFileSync(
      new URL("./worker.ts", import.meta.url),
      "utf8",
    );
    expect(workerSource).toContain("AgentRunWorker");
    expect(workerSource).not.toContain(apiKey);
    const engineSource = readFileSync(
      new URL("./engine.ts", import.meta.url),
      "utf8",
    );
    expect(engineSource).toMatch(/isHumanHolding\(task\.instanceId\)/);
    expect(engineSource).not.toContain("excludeControlSessionId");
  });
});

describe("T27 phase3 agent device factory", () => {
  it("acquires control as the run actor and never as system", async () => {
    const actorUserId = ownerId;
    const acquiredActors: string[] = [];
    const tickets: Array<{ sessionId: string; webSessionId: string }> = [];
    const actor = {
      user: {
        id: actorUserId,
        username: "operator",
        permissions: Object.values(PERMISSIONS),
      },
      storedSession: { id: "00000000-0000-4000-8000-0000000000w1" },
      session: { id: "00000000-0000-4000-8000-0000000000w1" },
      profile: { permissions: Object.values(PERMISSIONS) },
    } as unknown as AuthenticatedActor;
    const control: AgentControlGateway = {
      acquireControl: async (current) => {
        acquiredActors.push(current.user.id);
        return { id: controlSessionId } as Awaited<
          ReturnType<AgentControlGateway["acquireControl"]>
        >;
      },
      openRemoteAdb: async () =>
        ({
          endpoint: "127.0.0.1:5555",
          serial: "127.0.0.1:5555",
          openedAt: new Date().toISOString(),
          expiresAt: new Date().toISOString(),
        }) as Awaited<ReturnType<AgentControlGateway["openRemoteAdb"]>>,
      issueTicket: async (current, sessionId) => {
        tickets.push({
          sessionId,
          webSessionId: current.storedSession.id,
        });
        return {
          value: "ticket",
          websocketPath: `/ws/v1/control/${sessionId}`,
        } as Awaited<ReturnType<AgentControlGateway["issueTicket"]>>;
      },
      closeRemoteAdb: async () => undefined,
      releaseControl: async () => undefined,
      auditAgentToolCall: async () => undefined,
    };
    const logouts: string[] = [];
    const factory = createPhase3AgentDeviceFactory({
      auth: {
        createActorForUser: async (
          userId: string,
          _evidence: RequestEvidence,
        ) => {
          expect(userId).toBe(actorUserId);
          return { actor, sessionToken: "session-token" };
        },
        logout: async (current) => {
          logouts.push(current.user.id);
        },
      },
      control,
      bridgeBaseUrl: "http://bridge.test",
      serviceKey: "k".repeat(48),
    });
    const opened = await factory.open({
      instanceId,
      actorUserId,
      correlationId: randomUUID(),
    });
    expect(acquiredActors).toEqual([actorUserId]);
    expect(acquiredActors).not.toContain("system");
    expect(opened.controlSessionId).toBe(controlSessionId);
    expect(opened.actorLabel).toBe("operator");
    const device = opened.context.device;
    expect(device).toBeDefined();
    if (!device) throw new Error("device port missing");
    const shell = device.shell;
    expect(shell).toBeDefined();
    if (!shell) throw new Error("shell missing");
    await shell
      .call(device, "127.0.0.1:5555", "echo ok", 1_000)
      .catch(() => undefined);
    expect(tickets[0]).toEqual({
      sessionId: controlSessionId,
      webSessionId: actor.storedSession.id,
    });
    await opened.release();
    expect(logouts).toEqual([actorUserId]);
  });
});
