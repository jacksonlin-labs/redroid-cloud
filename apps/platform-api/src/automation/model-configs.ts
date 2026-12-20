import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import {
  PERMISSIONS,
  type AgentModelChoice,
  type AgentModelConfig,
} from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import { toJsonValue, jsonbParameter } from "./json-value.js";
import {
  decryptApiKey,
  encryptApiKey,
  readApiKeyMask,
} from "./credential-cipher.js";
import { isoTimestampOrNull } from "./timestamps.js";

export type AgentModelProvider = "anthropic" | "openai-compatible";

export type AgentModelConfigRecord = {
  id: string;
  ownerUserId: string;
  name: string;
  provider: AgentModelProvider;
  modelId: string;
  endpoint: string | null;
  apiKeyCiphertext: string;
  createdAt: string;
  updatedAt: string;
};

/** Oldest config owned by the actor. Never ranks by model price. */
export const resolveTenantDefaultModelConfig = (
  configs: readonly AgentModelConfigRecord[],
  ownerUserId: string,
): AgentModelConfigRecord | null => {
  const owned = configs.filter((record) => record.ownerUserId === ownerUserId);
  if (owned.length === 0) return null;
  const sorted = [...owned].sort((left, right) => {
    if (left.createdAt !== right.createdAt)
      return left.createdAt.localeCompare(right.createdAt);
    return left.id.localeCompare(right.id);
  });
  return sorted[0] ?? null;
};

export type ModelConfigAuditEvent = {
  actorId: string;
  actorLabel: string;
  action: string;
  targetId: string;
  correlationId: string;
  metadata: Record<string, unknown>;
};

export interface ModelConfigAuditSink {
  record(event: ModelConfigAuditEvent): Promise<void>;
}

export interface AgentModelConfigStore {
  insert(record: AgentModelConfigRecord): Promise<AgentModelConfigRecord>;
  list(): Promise<AgentModelConfigRecord[]>;
  get(id: string): Promise<AgentModelConfigRecord | null>;
  update(record: AgentModelConfigRecord): Promise<AgentModelConfigRecord>;
  delete(id: string): Promise<boolean>;
}

const iso = isoTimestampOrNull;

export class MemoryAgentModelConfigStore implements AgentModelConfigStore {
  readonly records = new Map<string, AgentModelConfigRecord>();

  async insert(
    record: AgentModelConfigRecord,
  ): Promise<AgentModelConfigRecord> {
    this.records.set(record.id, record);
    return record;
  }

  async list(): Promise<AgentModelConfigRecord[]> {
    return [...this.records.values()].sort((left, right) => {
      if (left.createdAt === right.createdAt)
        return right.id.localeCompare(left.id);
      return right.createdAt.localeCompare(left.createdAt);
    });
  }

  async get(id: string): Promise<AgentModelConfigRecord | null> {
    return this.records.get(id) ?? null;
  }

  async update(
    record: AgentModelConfigRecord,
  ): Promise<AgentModelConfigRecord> {
    this.records.set(record.id, record);
    return record;
  }

  async delete(id: string): Promise<boolean> {
    return this.records.delete(id);
  }
}

export class MemoryModelConfigAuditSink implements ModelConfigAuditSink {
  readonly events: ModelConfigAuditEvent[] = [];

  async record(event: ModelConfigAuditEvent): Promise<void> {
    this.events.push(event);
  }
}

type ConfigRow = {
  id: string;
  owner_user_id: string;
  name: string;
  provider: string;
  model_id: string;
  endpoint: string | null;
  api_key_ciphertext: string;
  created_at: Date | string;
  updated_at: Date | string;
};

const recordFrom = (row: ConfigRow): AgentModelConfigRecord => {
  if (row.provider !== "anthropic" && row.provider !== "openai-compatible")
    throw new Error(`unsupported agent model provider: ${row.provider}`);
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    name: row.name,
    provider: row.provider,
    modelId: row.model_id,
    endpoint: row.endpoint,
    apiKeyCiphertext: row.api_key_ciphertext,
    createdAt: iso(row.created_at) ?? "",
    updatedAt: iso(row.updated_at) ?? "",
  };
};

export class PostgresAgentModelConfigStore implements AgentModelConfigStore {
  constructor(private readonly sql: Sql) {}

  async insert(
    record: AgentModelConfigRecord,
  ): Promise<AgentModelConfigRecord> {
    const [row] = await this.sql<ConfigRow[]>`
      INSERT INTO agent_model_configs (
        id, owner_user_id, name, provider, model_id, endpoint, api_key_ciphertext,
        created_at, updated_at
      )
      VALUES (
        ${record.id},
        ${record.ownerUserId},
        ${record.name},
        ${record.provider},
        ${record.modelId},
        ${record.endpoint},
        ${record.apiKeyCiphertext},
        ${record.createdAt}::timestamptz,
        ${record.updatedAt}::timestamptz
      )
      RETURNING id, owner_user_id, name, provider, model_id, endpoint,
        api_key_ciphertext, created_at, updated_at
    `;
    if (!row) throw new Error("agent model config insert returned no row");
    return recordFrom(row);
  }

  async list(): Promise<AgentModelConfigRecord[]> {
    const rows = await this.sql<ConfigRow[]>`
      SELECT id, owner_user_id, name, provider, model_id, endpoint,
        api_key_ciphertext, created_at, updated_at
      FROM agent_model_configs
      ORDER BY created_at DESC, id DESC
    `;
    return rows.map(recordFrom);
  }

  async get(id: string): Promise<AgentModelConfigRecord | null> {
    const [row] = await this.sql<ConfigRow[]>`
      SELECT id, owner_user_id, name, provider, model_id, endpoint,
        api_key_ciphertext, created_at, updated_at
      FROM agent_model_configs
      WHERE id = ${id}
    `;
    return row ? recordFrom(row) : null;
  }

  async update(
    record: AgentModelConfigRecord,
  ): Promise<AgentModelConfigRecord> {
    const [row] = await this.sql<ConfigRow[]>`
      UPDATE agent_model_configs
      SET
        name = ${record.name},
        provider = ${record.provider},
        model_id = ${record.modelId},
        endpoint = ${record.endpoint},
        api_key_ciphertext = ${record.apiKeyCiphertext},
        updated_at = ${record.updatedAt}::timestamptz
      WHERE id = ${record.id}
      RETURNING id, owner_user_id, name, provider, model_id, endpoint,
        api_key_ciphertext, created_at, updated_at
    `;
    if (!row) throw new Error("agent model config update returned no row");
    return recordFrom(row);
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.sql`
      DELETE FROM agent_model_configs WHERE id = ${id} RETURNING id
    `;
    return rows.length > 0;
  }
}

export class PostgresModelConfigAuditSink implements ModelConfigAuditSink {
  constructor(private readonly sql: Sql) {}

  async record(event: ModelConfigAuditEvent): Promise<void> {
    const [audit] = await this.sql<Array<{ id: string }>>`
      INSERT INTO platform_audit_events (
        actor_type, actor_id, actor_label, source, action, target_type, target_id,
        result, request_id, correlation_id, metadata_json
      )
      VALUES (
        'user',
        ${event.actorId},
        ${event.actorLabel},
        'api',
        ${event.action},
        'agent_model_config',
        ${event.targetId},
        'succeeded',
        ${event.correlationId},
        ${event.correlationId},
        ${jsonbParameter(this.sql, event.metadata)}::jsonb
      )
      RETURNING id
    `;
    if (!audit) throw new Error("model config audit insert returned no row");
    await this.sql`
      INSERT INTO audit_outbox (event_type, aggregate_type, aggregate_id, payload_json)
      VALUES (
        'platform.audit.created',
        'platform_audit_event',
        ${audit.id},
        ${jsonbParameter(this.sql, {
          auditEventId: audit.id,
          correlationId: event.correlationId,
        })}::jsonb
      )
    `;
  }
}

const toView = (record: AgentModelConfigRecord): AgentModelConfig => ({
  id: record.id,
  name: record.name,
  provider: record.provider,
  modelId: record.modelId,
  endpoint: record.endpoint,
  apiKeyMask: readApiKeyMask(record.apiKeyCiphertext),
  ownerUserId: record.ownerUserId,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

const auditMetadata = (view: AgentModelConfig): Record<string, unknown> => ({
  name: view.name,
  provider: view.provider,
  modelId: view.modelId,
  endpoint: view.endpoint,
  apiKeyMask: view.apiKeyMask,
});

const assertManagePermission = (permissions: readonly string[]): void => {
  if (!permissions.includes(PERMISSIONS.AGENT_MODEL_MANAGE))
    throw new PlatformError(
      "PERMISSION_DENIED",
      "没有管理 Agent 模型的权限",
      403,
    );
};

const assertEndpoint = (
  value: string | null,
  provider: AgentModelProvider,
): string | null => {
  if (provider === "openai-compatible" && !value)
    throw new PlatformError(
      "VALIDATION_FAILED",
      "openai-compatible 必须提供 endpoint",
      400,
    );
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PlatformError("VALIDATION_FAILED", "endpoint 不是合法 URL", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new PlatformError(
      "VALIDATION_FAILED",
      "endpoint 只支持 http 或 https",
      400,
    );
  if (url.username !== "" || url.password !== "")
    throw new PlatformError("VALIDATION_FAILED", "endpoint 不得内嵌凭据", 400);
  return value;
};

export class ModelConfigRegistry {
  constructor(
    private readonly store: AgentModelConfigStore,
    private readonly audit: ModelConfigAuditSink,
    private readonly credentialSecret: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(input: {
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
    name: string;
    provider: AgentModelProvider;
    modelId: string;
    endpoint?: string;
    apiKey: string;
  }): Promise<AgentModelConfig> {
    assertManagePermission(input.actorPermissions);
    const now = this.now().toISOString();
    const record: AgentModelConfigRecord = {
      id: randomUUID(),
      ownerUserId: input.actorUserId,
      name: input.name,
      provider: input.provider,
      modelId: input.modelId,
      endpoint: assertEndpoint(input.endpoint ?? null, input.provider),
      apiKeyCiphertext: encryptApiKey(input.apiKey, this.credentialSecret),
      createdAt: now,
      updatedAt: now,
    };
    const view = toView(await this.store.insert(record));
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "agent.model.created",
      targetId: view.id,
      correlationId: input.correlationId,
      metadata: auditMetadata(view),
    });
    return view;
  }

  /** For starting a run (agent:run, checked by the caller). */
  async choices(): Promise<AgentModelChoice[]> {
    return (await this.store.list()).map((record) => ({
      id: record.id,
      name: record.name,
      modelId: record.modelId,
    }));
  }

  async list(actorPermissions: readonly string[]): Promise<AgentModelConfig[]> {
    assertManagePermission(actorPermissions);
    return (await this.store.list()).map(toView);
  }

  async get(
    id: string,
    actorPermissions: readonly string[],
  ): Promise<AgentModelConfig> {
    assertManagePermission(actorPermissions);
    const record = await this.store.get(id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "模型配置不存在", 404);
    return toView(record);
  }

  async update(input: {
    id: string;
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
    name?: string;
    provider?: AgentModelProvider;
    modelId?: string;
    endpoint?: string | null;
    apiKey?: string;
  }): Promise<AgentModelConfig> {
    assertManagePermission(input.actorPermissions);
    if (
      input.name === undefined &&
      input.provider === undefined &&
      input.modelId === undefined &&
      input.endpoint === undefined &&
      input.apiKey === undefined
    )
      throw new PlatformError("VALIDATION_FAILED", "没有要更新的字段", 400);
    const existing = await this.store.get(input.id);
    if (!existing)
      throw new PlatformError("VALIDATION_FAILED", "模型配置不存在", 404);
    const provider = input.provider ?? existing.provider;
    const endpoint =
      input.endpoint === undefined ? existing.endpoint : input.endpoint;
    const record: AgentModelConfigRecord = {
      ...existing,
      name: input.name ?? existing.name,
      provider,
      modelId: input.modelId ?? existing.modelId,
      endpoint: assertEndpoint(endpoint, provider),
      apiKeyCiphertext:
        input.apiKey === undefined
          ? existing.apiKeyCiphertext
          : encryptApiKey(input.apiKey, this.credentialSecret),
      updatedAt: this.now().toISOString(),
    };
    const view = toView(await this.store.update(record));
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "agent.model.updated",
      targetId: view.id,
      correlationId: input.correlationId,
      metadata: auditMetadata(view),
    });
    return view;
  }

  async delete(input: {
    id: string;
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
  }): Promise<void> {
    assertManagePermission(input.actorPermissions);
    const existing = await this.store.get(input.id);
    if (!existing)
      throw new PlatformError("VALIDATION_FAILED", "模型配置不存在", 404);
    const view = toView(existing);
    const deleted = await this.store.delete(input.id);
    if (!deleted)
      throw new PlatformError("VALIDATION_FAILED", "模型配置不存在", 404);
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "agent.model.deleted",
      targetId: view.id,
      correlationId: input.correlationId,
      metadata: auditMetadata(view),
    });
  }
}

/** Production decrypt path. HTTP handlers must not call this. */
export class WorkerModelCredentialVault {
  constructor(
    private readonly store: AgentModelConfigStore,
    private readonly credentialSecret: string,
  ) {}

  async decryptForWorker(id: string): Promise<{
    id: string;
    provider: AgentModelProvider;
    modelId: string;
    endpoint: string | null;
    apiKey: string;
  }> {
    const record = await this.store.get(id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "模型配置不存在", 404);
    return {
      id: record.id,
      provider: record.provider,
      modelId: record.modelId,
      endpoint: record.endpoint,
      apiKey: decryptApiKey(record.apiKeyCiphertext, this.credentialSecret),
    };
  }
}
