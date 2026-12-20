import { randomUUID } from "node:crypto";

import type { DeviceLease, ToolContext } from "@redroid/mcp-tools";

import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import { createBridgeDevicePort } from "../mcp-bridge-device.js";
import type { Phase3Service } from "../phase3/service.js";
import {
  AgentRunRegistry,
  type AgentRunRecord,
  type AgentRunStore,
} from "./agent-runs.js";
import { createLlmTurn } from "./llm-create.js";
import type { LlmTurn, LlmTurnConfig } from "./llm.js";
import type { WorkerModelCredentialVault } from "./model-configs.js";

const nowIso = (): string => new Date().toISOString();

const TERMINAL_RUN_STATUSES = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
  "partial",
  "paused",
]);

export type AgentDeviceHandle = {
  controlSessionId: string;
  context: ToolContext;
  actorLabel: string;
  release: () => Promise<void>;
};

export interface AgentDeviceFactory {
  open(input: {
    instanceId: string;
    actorUserId: string;
    correlationId: string;
  }): Promise<AgentDeviceHandle>;
}

export type AgentInitiatorAuth = {
  createActorForUser(
    userId: string,
    evidence: RequestEvidence,
  ): Promise<{ actor: AuthenticatedActor; sessionToken: string }>;
  logout(actor: AuthenticatedActor, evidence: RequestEvidence): Promise<void>;
};

export type AgentControlGateway = {
  acquireControl: Phase3Service["acquireControl"];
  openRemoteAdb: Phase3Service["openRemoteAdb"];
  issueTicket: Phase3Service["issueTicket"];
  closeRemoteAdb: Phase3Service["closeRemoteAdb"];
  releaseControl: Phase3Service["releaseControl"];
  auditAgentToolCall: Phase3Service["auditAgentToolCall"];
};

export const createPhase3AgentDeviceFactory = (deps: {
  auth: AgentInitiatorAuth;
  control: AgentControlGateway;
  bridgeBaseUrl: string;
  publicBaseUrl?: string;
  serviceKey: string;
}): AgentDeviceFactory => ({
  async open(input) {
    const evidence: RequestEvidence = {
      requestId: randomUUID(),
      correlationId: input.correlationId,
      ipHash: null,
      userAgentSummary: "automation-worker",
    };
    const { actor, sessionToken } = await deps.auth.createActorForUser(
      input.actorUserId,
      evidence,
    );
    let sessionId: string | undefined;
    try {
      const acquired = await deps.control.acquireControl(
        actor,
        input.instanceId,
        randomUUID(),
        evidence,
      );
      if (!acquired) throw new Error("控制会话正在建立中，请稍后重试");
      sessionId = acquired.id;
      const controlSessionId = acquired.id;
      const endpoint = await deps.control.openRemoteAdb(
        actor,
        controlSessionId,
        evidence,
      );
      const lease: DeviceLease = {
        instanceId: input.instanceId,
        displayName: input.instanceId,
        controlSessionId,
        endpoint: endpoint.endpoint,
        expiresAt: endpoint.expiresAt ?? null,
      };
      const device = createBridgeDevicePort({
        bridgeBaseUrl: deps.bridgeBaseUrl,
        publicBaseUrl: deps.publicBaseUrl,
        serviceKey: deps.serviceKey,
        sessionToken,
        issueTicket: async (_endpoint, capabilities) => {
          const issued = await deps.control.issueTicket(
            actor,
            controlSessionId,
            [...capabilities] as Parameters<Phase3Service["issueTicket"]>[2],
            evidence,
          );
          return {
            ticket: issued.value,
            websocketPath: issued.websocketPath,
          };
        },
      });
      return {
        controlSessionId,
        actorLabel: actor.user.username,
        context: {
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
          scopes: actor.profile.permissions,
          audit: async (record) => {
            await deps.control.auditAgentToolCall(actor, evidence, record);
          },
        },
        release: async () => {
          try {
            await deps.control
              .closeRemoteAdb(actor, controlSessionId, evidence)
              .catch(() => undefined);
            await deps.control.releaseControl(
              actor,
              controlSessionId,
              false,
              evidence,
            );
          } finally {
            await deps.auth.logout(actor, evidence);
          }
        },
      };
    } catch (error) {
      if (sessionId)
        await deps.control
          .releaseControl(actor, sessionId, false, evidence)
          .catch(() => undefined);
      await deps.auth.logout(actor, evidence).catch(() => undefined);
      throw error;
    }
  },
});

export class AgentRunWorker {
  constructor(
    private readonly deps: {
      registry: AgentRunRegistry;
      store: AgentRunStore;
      vault: Pick<WorkerModelCredentialVault, "decryptForWorker"> | null;
      devices: AgentDeviceFactory | null;
      createLlm?: (config: LlmTurnConfig) => LlmTurn;
    },
  ) {}

  async tick(): Promise<number> {
    const vault = this.deps.vault;
    const devices = this.deps.devices;
    if (!vault || !devices) return 0;
    const claimed = await this.deps.store.claimQueued();
    if (!claimed) return 0;
    let opened: AgentDeviceHandle | undefined;
    try {
      opened = await devices.open({
        instanceId: claimed.instanceId,
        actorUserId: claimed.actorUserId,
        correlationId: claimed.id,
      });
    } catch {
      await this.revertToQueued(claimed);
      return 0;
    }
    try {
      const creds = await vault.decryptForWorker(claimed.modelConfigId);
      const withSession = await this.deps.store.update({
        ...claimed,
        controlSessionId: opened.controlSessionId,
        updatedAt: nowIso(),
      });
      const createLlm = this.deps.createLlm ?? createLlmTurn;
      await this.deps.registry.execute(withSession.id, {
        llm: createLlm({
          provider: creds.provider,
          modelId: creds.modelId,
          endpoint: creds.endpoint,
          apiKey: creds.apiKey,
        }),
        context: opened.context,
        actorLabel: opened.actorLabel,
        correlationId: claimed.id,
      });
      return 1;
    } catch {
      const current = await this.deps.store.get(claimed.id);
      if (current && current.controlSessionId === null) {
        await this.revertToQueued(current);
        return 0;
      }
      await this.failRun(claimed.id);
      return 1;
    } finally {
      await opened.release().catch(() => undefined);
    }
  }

  private async revertToQueued(record: AgentRunRecord): Promise<void> {
    await this.deps.store.update({
      ...record,
      status: "queued",
      controlSessionId: null,
      startedAt: null,
      finishedAt: null,
      updatedAt: nowIso(),
    });
  }

  private async failRun(id: string): Promise<void> {
    const current = await this.deps.store.get(id);
    if (!current || TERMINAL_RUN_STATUSES.has(current.status)) return;
    const timestamp = nowIso();
    await this.deps.store.update({
      ...current,
      status: "failed",
      finishedAt: current.finishedAt ?? timestamp,
      updatedAt: timestamp,
    });
  }
}
