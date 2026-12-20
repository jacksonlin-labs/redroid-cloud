import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import {
  PERMISSIONS,
  parseScriptDefinition,
  scriptRequiresShellPermission,
  type ScriptDefinition,
} from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import { jsonbParameter } from "./json-value.js";
import { isoTimestampOrNull } from "./timestamps.js";
import {
  auditContext,
  noopConfigAudit,
  type ConfigAuditContext,
  type ConfigAuditSink,
} from "./config-audit.js";

export type ScriptLifecycle = "draft" | "published";

export type AutomationScriptRecord = {
  id: string;
  name: string;
  description: string | null;
  ownerUserId: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
};

export type AutomationScriptVersionRecord = {
  id: string;
  scriptId: string;
  version: number;
  definition: ScriptDefinition;
  publishedAt: string | null;
  createdByUserId: string;
  createdAt: string;
};

export type AutomationScriptView = {
  id: string;
  name: string;
  description: string | null;
  status: ScriptLifecycle;
  ownerUserId: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  versions: AutomationScriptVersionView[];
};

export type AutomationScriptVersionView = {
  id: string;
  version: number;
  status: ScriptLifecycle;
  definition: ScriptDefinition;
  publishedAt: string | null;
  createdByUserId: string;
  createdAt: string;
};

export type AutomationScriptSummary = {
  id: string;
  name: string;
  description: string | null;
  status: ScriptLifecycle;
  ownerUserId: string;
  latestVersion: number;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
};

export interface AutomationScriptStore {
  insertScript(input: {
    name: string;
    description: string | null;
    ownerUserId: string;
    createdByUserId: string;
  }): Promise<AutomationScriptRecord>;
  insertVersion(input: {
    scriptId: string;
    version: number;
    definition: ScriptDefinition;
    createdByUserId: string;
  }): Promise<AutomationScriptVersionRecord>;
  getScript(scriptId: string): Promise<AutomationScriptRecord | null>;
  listScripts(): Promise<AutomationScriptRecord[]>;
  listVersions(scriptId: string): Promise<AutomationScriptVersionRecord[]>;
  publishVersion(
    scriptId: string,
    version: number,
  ): Promise<AutomationScriptVersionRecord | null>;
  touchScript(scriptId: string): Promise<AutomationScriptRecord | null>;
  /** Hides the script; its versions stay for the jobs that ran them. */
  softDeleteScript(scriptId: string): Promise<boolean>;
}

const nowIso = () => new Date().toISOString();

const parseStoredDefinition = (value: unknown): ScriptDefinition => {
  const raw =
    typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return parseScriptDefinition(raw);
};

export class MemoryAutomationScriptStore implements AutomationScriptStore {
  readonly scripts = new Map<string, AutomationScriptRecord>();
  readonly versions = new Map<string, AutomationScriptVersionRecord[]>();
  private sequence = 0;

  private stamp(): string {
    return new Date(1_704_067_200_000 + this.sequence++).toISOString();
  }

  async insertScript(input: {
    name: string;
    description: string | null;
    ownerUserId: string;
    createdByUserId: string;
  }): Promise<AutomationScriptRecord> {
    const createdAt = this.stamp();
    const record: AutomationScriptRecord = {
      id: randomUUID(),
      name: input.name,
      description: input.description,
      ownerUserId: input.ownerUserId,
      createdByUserId: input.createdByUserId,
      createdAt,
      updatedAt: createdAt,
    };
    this.scripts.set(record.id, record);
    this.versions.set(record.id, []);
    return record;
  }

  async insertVersion(input: {
    scriptId: string;
    version: number;
    definition: ScriptDefinition;
    createdByUserId: string;
  }): Promise<AutomationScriptVersionRecord> {
    const record: AutomationScriptVersionRecord = {
      id: randomUUID(),
      scriptId: input.scriptId,
      version: input.version,
      definition: input.definition,
      publishedAt: null,
      createdByUserId: input.createdByUserId,
      createdAt: this.stamp(),
    };
    const list = this.versions.get(input.scriptId) ?? [];
    list.push(record);
    this.versions.set(input.scriptId, list);
    return record;
  }

  async getScript(scriptId: string): Promise<AutomationScriptRecord | null> {
    return this.scripts.get(scriptId) ?? null;
  }

  async listScripts(): Promise<AutomationScriptRecord[]> {
    return [...this.scripts.values()].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    );
  }

  async listVersions(
    scriptId: string,
  ): Promise<AutomationScriptVersionRecord[]> {
    return [...(this.versions.get(scriptId) ?? [])].sort(
      (left, right) => left.version - right.version,
    );
  }

  async publishVersion(
    scriptId: string,
    version: number,
  ): Promise<AutomationScriptVersionRecord | null> {
    const list = this.versions.get(scriptId);
    const record = list?.find((item) => item.version === version);
    if (!record) return null;
    if (record.publishedAt === null) record.publishedAt = nowIso();
    return record;
  }

  async touchScript(scriptId: string): Promise<AutomationScriptRecord | null> {
    const record = this.scripts.get(scriptId);
    if (!record) return null;
    record.updatedAt = this.stamp();
    return record;
  }

  async softDeleteScript(scriptId: string): Promise<boolean> {
    // Versions stay, as in Postgres: jobs and schedules reference them.
    return this.scripts.delete(scriptId);
  }
}

type ScriptRow = {
  id: string;
  name: string;
  description: string | null;
  owner_user_id: string;
  created_by_user_id: string;
  created_at: Date | string;
  updated_at: Date | string;
};

type VersionRow = {
  id: string;
  script_id: string;
  version: number;
  definition_json: unknown;
  published_at: Date | string | null;
  created_by_user_id: string;
  created_at: Date | string;
};

const iso = isoTimestampOrNull;

const scriptFrom = (row: ScriptRow): AutomationScriptRecord => ({
  id: row.id,
  name: row.name,
  description: row.description,
  ownerUserId: row.owner_user_id,
  createdByUserId: row.created_by_user_id,
  createdAt: iso(row.created_at) ?? "",
  updatedAt: iso(row.updated_at) ?? "",
});

const versionFrom = (row: VersionRow): AutomationScriptVersionRecord => ({
  id: row.id,
  scriptId: row.script_id,
  version: row.version,
  definition: parseStoredDefinition(row.definition_json),
  publishedAt: iso(row.published_at),
  createdByUserId: row.created_by_user_id,
  createdAt: iso(row.created_at) ?? "",
});

export class PostgresAutomationScriptStore implements AutomationScriptStore {
  constructor(private readonly sql: Sql) {}

  async insertScript(input: {
    name: string;
    description: string | null;
    ownerUserId: string;
    createdByUserId: string;
  }): Promise<AutomationScriptRecord> {
    const [row] = await this.sql<ScriptRow[]>`
      INSERT INTO automation_scripts (
        name, description, owner_user_id, created_by_user_id
      )
      VALUES (
        ${input.name},
        ${input.description},
        ${input.ownerUserId},
        ${input.createdByUserId}
      )
      RETURNING id, name, description, owner_user_id, created_by_user_id,
        created_at, updated_at
    `;
    if (!row) throw new Error("automation script insert returned no row");
    return scriptFrom(row);
  }

  async insertVersion(input: {
    scriptId: string;
    version: number;
    definition: ScriptDefinition;
    createdByUserId: string;
  }): Promise<AutomationScriptVersionRecord> {
    const [row] = await this.sql<VersionRow[]>`
      INSERT INTO automation_script_versions (
        script_id, version, definition_json, created_by_user_id
      )
      VALUES (
        ${input.scriptId},
        ${input.version},
        ${jsonbParameter(this.sql, input.definition)}::jsonb,
        ${input.createdByUserId}
      )
      RETURNING id, script_id, version, definition_json, published_at,
        created_by_user_id, created_at
    `;
    if (!row)
      throw new Error("automation script version insert returned no row");
    return versionFrom(row);
  }

  async getScript(scriptId: string): Promise<AutomationScriptRecord | null> {
    const [row] = await this.sql<ScriptRow[]>`
      SELECT id, name, description, owner_user_id, created_by_user_id,
        created_at, updated_at
      FROM automation_scripts
      WHERE id = ${scriptId} AND deleted_at IS NULL
      LIMIT 1
    `;
    return row ? scriptFrom(row) : null;
  }

  async listScripts(): Promise<AutomationScriptRecord[]> {
    const rows = await this.sql<ScriptRow[]>`
      SELECT id, name, description, owner_user_id, created_by_user_id,
        created_at, updated_at
      FROM automation_scripts
      WHERE deleted_at IS NULL
      ORDER BY updated_at DESC
    `;
    return rows.map(scriptFrom);
  }

  async listVersions(
    scriptId: string,
  ): Promise<AutomationScriptVersionRecord[]> {
    const rows = await this.sql<VersionRow[]>`
      SELECT id, script_id, version, definition_json, published_at,
        created_by_user_id, created_at
      FROM automation_script_versions
      WHERE script_id = ${scriptId}
      ORDER BY version ASC
    `;
    return rows.map(versionFrom);
  }

  async publishVersion(
    scriptId: string,
    version: number,
  ): Promise<AutomationScriptVersionRecord | null> {
    const [row] = await this.sql<VersionRow[]>`
      UPDATE automation_script_versions
      SET published_at = COALESCE(published_at, now()),
          updated_at = now()
      WHERE script_id = ${scriptId} AND version = ${version}
      RETURNING id, script_id, version, definition_json, published_at,
        created_by_user_id, created_at
    `;
    return row ? versionFrom(row) : null;
  }

  async touchScript(scriptId: string): Promise<AutomationScriptRecord | null> {
    const [row] = await this.sql<ScriptRow[]>`
      UPDATE automation_scripts
      SET updated_at = now()
      WHERE id = ${scriptId} AND deleted_at IS NULL
      RETURNING id, name, description, owner_user_id, created_by_user_id,
        created_at, updated_at
    `;
    return row ? scriptFrom(row) : null;
  }

  async softDeleteScript(scriptId: string): Promise<boolean> {
    const rows = await this.sql`
      UPDATE automation_scripts
      SET deleted_at = now(), updated_at = now()
      WHERE id = ${scriptId} AND deleted_at IS NULL
      RETURNING id
    `;
    return rows.length > 0;
  }
}

const versionStatus = (publishedAt: string | null): ScriptLifecycle =>
  publishedAt ? "published" : "draft";

const toVersionView = (
  record: AutomationScriptVersionRecord,
): AutomationScriptVersionView => ({
  id: record.id,
  version: record.version,
  status: versionStatus(record.publishedAt),
  definition: record.definition,
  publishedAt: record.publishedAt,
  createdByUserId: record.createdByUserId,
  createdAt: record.createdAt,
});

const toView = (
  script: AutomationScriptRecord,
  versions: readonly AutomationScriptVersionRecord[],
): AutomationScriptView => ({
  id: script.id,
  name: script.name,
  description: script.description,
  status: versions.some((version) => version.publishedAt)
    ? "published"
    : "draft",
  ownerUserId: script.ownerUserId,
  createdByUserId: script.createdByUserId,
  createdAt: script.createdAt,
  updatedAt: script.updatedAt,
  versions: versions.map(toVersionView),
});

const toSummary = (
  script: AutomationScriptRecord,
  versions: readonly AutomationScriptVersionRecord[],
): AutomationScriptSummary => {
  const published = [...versions]
    .filter((version) => version.publishedAt)
    .sort((left, right) => right.version - left.version)[0];
  const latest = versions[versions.length - 1];
  return {
    id: script.id,
    name: script.name,
    description: script.description,
    status: published ? "published" : "draft",
    ownerUserId: script.ownerUserId,
    latestVersion: latest?.version ?? 0,
    publishedVersion: published?.version ?? null,
    createdAt: script.createdAt,
    updatedAt: script.updatedAt,
  };
};

const parseDefinition = (input: unknown): ScriptDefinition => {
  try {
    return parseScriptDefinition(input);
  } catch (error) {
    throw new PlatformError(
      "VALIDATION_FAILED",
      error instanceof Error ? error.message : "脚本定义无效",
      400,
    );
  }
};

const requireShellPermission = (
  definition: ScriptDefinition,
  actorPermissions: readonly string[],
) => {
  if (
    scriptRequiresShellPermission(definition) &&
    !actorPermissions.includes(PERMISSIONS.AUTOMATION_ACTION_SHELL)
  )
    throw new PlatformError(
      "PERMISSION_DENIED",
      "含 shell 步骤的脚本需要 automation:action:shell",
      403,
    );
};

export class ScriptRegistry {
  constructor(
    private readonly store: AutomationScriptStore,
    private readonly audit: ConfigAuditSink = noopConfigAudit,
  ) {}

  private async record(
    actorUserId: string,
    context: ConfigAuditContext | undefined,
    action: string,
    scriptId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    const { actorLabel, correlationId } = auditContext(
      actorUserId,
      context,
      `script_${scriptId}_${Date.now()}`,
    );
    await this.audit.record({
      actorId: actorUserId,
      actorLabel,
      action,
      targetType: "automation_script",
      targetId: scriptId,
      correlationId,
      metadata,
    });
  }

  async create(input: {
    actorUserId: string;
    ownerUserId: string;
    actorPermissions: readonly string[];
    definition: unknown;
    audit?: ConfigAuditContext;
  }): Promise<AutomationScriptView> {
    if (!input.actorPermissions.includes(PERMISSIONS.AUTOMATION_SCRIPT_CREATE))
      throw new PlatformError("PERMISSION_DENIED", "没有创建脚本的权限", 403);
    const definition = parseDefinition(input.definition);
    requireShellPermission(definition, input.actorPermissions);
    const script = await this.store.insertScript({
      name: definition.name,
      description: definition.description ?? null,
      ownerUserId: input.ownerUserId,
      createdByUserId: input.actorUserId,
    });
    await this.store.insertVersion({
      scriptId: script.id,
      version: 1,
      definition,
      createdByUserId: input.actorUserId,
    });
    await this.record(
      input.actorUserId,
      input.audit,
      "automation.script.created",
      script.id,
      { name: definition.name, ownerUserId: input.ownerUserId, version: 1 },
    );
    return this.get(script.id);
  }

  async addVersion(input: {
    scriptId: string;
    actorUserId: string;
    actorPermissions: readonly string[];
    definition: unknown;
    audit?: ConfigAuditContext;
  }): Promise<AutomationScriptView> {
    if (!input.actorPermissions.includes(PERMISSIONS.AUTOMATION_SCRIPT_UPDATE))
      throw new PlatformError("PERMISSION_DENIED", "没有更新脚本的权限", 403);
    const script = await this.store.getScript(input.scriptId);
    if (!script)
      throw new PlatformError("VALIDATION_FAILED", "脚本不存在", 404);
    const definition = parseDefinition(input.definition);
    requireShellPermission(definition, input.actorPermissions);
    const versions = await this.store.listVersions(script.id);
    const next = (versions[versions.length - 1]?.version ?? 0) + 1;
    await this.store.insertVersion({
      scriptId: script.id,
      version: next,
      definition,
      createdByUserId: input.actorUserId,
    });
    await this.store.touchScript(script.id);
    await this.record(
      input.actorUserId,
      input.audit,
      "automation.script.version_created",
      script.id,
      { name: definition.name, version: next },
    );
    return this.get(script.id);
  }

  async publish(input: {
    scriptId: string;
    version: number;
    actorUserId: string;
    actorPermissions: readonly string[];
    audit?: ConfigAuditContext;
  }): Promise<AutomationScriptView> {
    if (!input.actorPermissions.includes(PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH))
      throw new PlatformError("PERMISSION_DENIED", "没有发布脚本的权限", 403);
    const published = await this.store.publishVersion(
      input.scriptId,
      input.version,
    );
    if (!published)
      throw new PlatformError("VALIDATION_FAILED", "脚本版本不存在", 404);
    await this.store.touchScript(input.scriptId);
    await this.record(
      input.actorUserId,
      input.audit,
      "automation.script.published",
      input.scriptId,
      { version: input.version },
    );
    return this.get(input.scriptId);
  }

  /**
   * Soft-deletes a script: it leaves lists, MCP tools and new runs; versions
   * stay for the jobs that ran them. Callers refuse first while an active
   * schedule still points at it (see ScheduleRegistry.activeForScript).
   */
  async delete(input: {
    scriptId: string;
    actorUserId: string;
    actorPermissions: readonly string[];
    audit?: ConfigAuditContext;
  }): Promise<void> {
    if (!input.actorPermissions.includes(PERMISSIONS.AUTOMATION_SCRIPT_DELETE))
      throw new PlatformError("PERMISSION_DENIED", "没有删除脚本的权限", 403);
    const script = await this.store.getScript(input.scriptId);
    if (!script)
      throw new PlatformError("VALIDATION_FAILED", "脚本不存在", 404);
    if (!(await this.store.softDeleteScript(script.id)))
      throw new PlatformError("VALIDATION_FAILED", "脚本不存在", 404);
    await this.record(
      input.actorUserId,
      input.audit,
      "automation.script.deleted",
      script.id,
      { name: script.name, ownerUserId: script.ownerUserId },
    );
  }

  /** Names for job lists; a deleted script is simply absent. */
  async names(scriptIds: Iterable<string>): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const id of new Set(scriptIds)) {
      const script = await this.store.getScript(id);
      if (script) names.set(id, script.name);
    }
    return names;
  }

  async get(scriptId: string): Promise<AutomationScriptView> {
    const script = await this.store.getScript(scriptId);
    if (!script)
      throw new PlatformError("VALIDATION_FAILED", "脚本不存在", 404);
    return toView(script, await this.store.listVersions(script.id));
  }

  async list(): Promise<AutomationScriptSummary[]> {
    const scripts = await this.store.listScripts();
    const summaries: AutomationScriptSummary[] = [];
    for (const script of scripts)
      summaries.push(
        toSummary(script, await this.store.listVersions(script.id)),
      );
    return summaries;
  }

  async publishedVersion(
    scriptId: string,
    version?: number,
  ): Promise<AutomationScriptVersionView> {
    const view = await this.get(scriptId);
    const published =
      version === undefined
        ? [...view.versions]
            .filter((item) => item.status === "published")
            .sort((left, right) => right.version - left.version)[0]
        : view.versions.find((item) => item.version === version);
    if (!published || published.status !== "published")
      throw new PlatformError(
        "VALIDATION_FAILED",
        `脚本尚未发布：${scriptId}`,
        400,
      );
    return published;
  }
}
