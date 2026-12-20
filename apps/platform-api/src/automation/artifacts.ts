import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import {
  PERMISSIONS,
  automationArtifactKindSchema,
  type AutomationArtifact,
  type AutomationArtifactKind,
} from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import { isoTimestampOrNull } from "./timestamps.js";

/** Workspace screenshot capture TTL in phase4-gateway, not the 30min content registry default. */
export const ARTIFACT_RETENTION_MS = 4 * 60 * 60_000;
export const SHELL_OUTPUT_LIMIT_BYTES = 64 * 1024;
export const DEFAULT_ARTIFACT_DIR =
  "/var/lib/redroid-cloud/automation-artifacts";

export type ArtifactRecord = {
  id: string;
  jobId: string;
  taskRunId: string | null;
  kind: AutomationArtifactKind;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storageKey: string;
  expiresAt: string;
  createdAt: string;
};

export type ArtifactContent = {
  bytes: Buffer;
  contentType: string;
  fileName: string;
};

export interface ArtifactBlobStore {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

export interface ArtifactMetadataStore {
  insert(record: ArtifactRecord): Promise<ArtifactRecord>;
  listByJob(jobId: string): Promise<ArtifactRecord[]>;
  get(id: string): Promise<ArtifactRecord | null>;
  listPurgeable(now: Date): Promise<ArtifactRecord[]>;
  markPurged(ids: readonly string[]): Promise<void>;
}

export type PutArtifactInput = {
  jobId: string;
  taskRunId: string | null;
  kind: AutomationArtifactKind;
  fileName: string;
  contentType: string;
  bytes: Buffer;
};

const iso = isoTimestampOrNull;

export const sanitizeArtifactFileName = (name: string): string => {
  const base = name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 200);
  return base.length > 0 ? base : "artifact";
};

export const truncateUtf8 = (text: string, maxBytes: number): Buffer => {
  const encoded = Buffer.from(text, "utf8");
  if (encoded.length <= maxBytes) return encoded;
  return encoded.subarray(0, maxBytes);
};

export class MemoryArtifactBlobStore implements ArtifactBlobStore {
  readonly blobs = new Map<string, Buffer>();

  async put(key: string, bytes: Buffer): Promise<void> {
    this.blobs.set(key, bytes);
  }

  async get(key: string): Promise<Buffer | null> {
    return this.blobs.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.blobs.delete(key);
  }
}

export class MemoryArtifactStore implements ArtifactMetadataStore {
  readonly records = new Map<string, ArtifactRecord>();

  async insert(record: ArtifactRecord): Promise<ArtifactRecord> {
    this.records.set(record.id, record);
    return record;
  }

  async listByJob(jobId: string): Promise<ArtifactRecord[]> {
    return [...this.records.values()]
      .filter((record) => record.jobId === jobId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async get(id: string): Promise<ArtifactRecord | null> {
    return this.records.get(id) ?? null;
  }

  async listPurgeable(now: Date): Promise<ArtifactRecord[]> {
    const cutoff = now.toISOString();
    return [...this.records.values()].filter(
      (record) => record.storageKey !== "" && record.expiresAt <= cutoff,
    );
  }

  async markPurged(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      const record = this.records.get(id);
      if (!record) continue;
      this.records.set(id, { ...record, storageKey: "" });
    }
  }
}

export class FsArtifactBlobStore implements ArtifactBlobStore {
  constructor(private readonly root: string) {}

  private pathFor(key: string): string {
    if (key.includes("\0") || key.includes("..") || key.startsWith("/"))
      throw new Error("invalid artifact storage key");
    const root = resolve(this.root);
    const full = resolve(root, key);
    if (full !== root && !full.startsWith(root + sep))
      throw new Error("invalid artifact storage key");
    return full;
  }

  async put(key: string, bytes: Buffer): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.pathFor(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.pathFor(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

type ArtifactRow = {
  id: string;
  job_id: string;
  task_run_id: string | null;
  kind: string;
  file_name: string;
  content_type: string;
  size_bytes: number | string;
  storage_key: string;
  expires_at: Date | string;
  created_at: Date | string;
};

const recordFrom = (row: ArtifactRow): ArtifactRecord => {
  const kind = automationArtifactKindSchema.parse(row.kind);
  return {
    id: row.id,
    jobId: row.job_id,
    taskRunId: row.task_run_id,
    kind,
    fileName: row.file_name,
    contentType: row.content_type,
    sizeBytes: Number(row.size_bytes),
    storageKey: row.storage_key,
    expiresAt: iso(row.expires_at) ?? "",
    createdAt: iso(row.created_at) ?? "",
  };
};

export class PostgresArtifactStore implements ArtifactMetadataStore {
  constructor(private readonly sql: Sql) {}

  async insert(record: ArtifactRecord): Promise<ArtifactRecord> {
    const [row] = await this.sql<ArtifactRow[]>`
      INSERT INTO automation_artifacts (
        id, job_id, task_run_id, kind, file_name, content_type,
        size_bytes, storage_key, expires_at, created_at
      )
      VALUES (
        ${record.id},
        ${record.jobId},
        ${record.taskRunId},
        ${record.kind},
        ${record.fileName},
        ${record.contentType},
        ${record.sizeBytes},
        ${record.storageKey},
        ${record.expiresAt}::timestamptz,
        ${record.createdAt}::timestamptz
      )
      RETURNING id, job_id, task_run_id, kind, file_name, content_type,
        size_bytes, storage_key, expires_at, created_at
    `;
    if (!row) throw new Error("automation artifact insert returned no row");
    return recordFrom(row);
  }

  async listByJob(jobId: string): Promise<ArtifactRecord[]> {
    const rows = await this.sql<ArtifactRow[]>`
      SELECT id, job_id, task_run_id, kind, file_name, content_type,
        size_bytes, storage_key, expires_at, created_at
      FROM automation_artifacts
      WHERE job_id = ${jobId}
      ORDER BY created_at ASC, id ASC
    `;
    return rows.map(recordFrom);
  }

  async get(id: string): Promise<ArtifactRecord | null> {
    const [row] = await this.sql<ArtifactRow[]>`
      SELECT id, job_id, task_run_id, kind, file_name, content_type,
        size_bytes, storage_key, expires_at, created_at
      FROM automation_artifacts
      WHERE id = ${id}
    `;
    return row ? recordFrom(row) : null;
  }

  async listPurgeable(now: Date): Promise<ArtifactRecord[]> {
    const rows = await this.sql<ArtifactRow[]>`
      SELECT id, job_id, task_run_id, kind, file_name, content_type,
        size_bytes, storage_key, expires_at, created_at
      FROM automation_artifacts
      WHERE expires_at <= ${now.toISOString()}::timestamptz
        AND storage_key <> ''
    `;
    return rows.map(recordFrom);
  }

  async markPurged(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.sql`
      UPDATE automation_artifacts
      SET storage_key = ''
      WHERE id = ANY(${ids})
    `;
  }
}

export type ArtifactRegistryOptions = {
  now?: () => Date;
  retentionMs?: number;
};

export class ArtifactRegistry {
  private readonly now: () => Date;
  private readonly retentionMs: number;

  constructor(
    private readonly store: ArtifactMetadataStore,
    private readonly blobs: ArtifactBlobStore,
    options: ArtifactRegistryOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.retentionMs = options.retentionMs ?? ARTIFACT_RETENTION_MS;
  }

  async put(input: PutArtifactInput): Promise<AutomationArtifact> {
    const kind = automationArtifactKindSchema.parse(input.kind);
    const createdAt = this.now();
    const id = randomUUID();
    const storageKey = `${input.jobId}/${id}`;
    const record: ArtifactRecord = {
      id,
      jobId: input.jobId,
      taskRunId: input.taskRunId,
      kind,
      fileName: sanitizeArtifactFileName(input.fileName),
      contentType: input.contentType,
      sizeBytes: input.bytes.length,
      storageKey,
      expiresAt: new Date(createdAt.getTime() + this.retentionMs).toISOString(),
      createdAt: createdAt.toISOString(),
    };
    await this.blobs.put(storageKey, input.bytes);
    try {
      await this.store.insert(record);
    } catch (error) {
      await this.blobs.delete(storageKey);
      throw error;
    }
    return this.toView(record, createdAt);
  }

  async list(jobId: string): Promise<AutomationArtifact[]> {
    const now = this.now();
    const records = await this.store.listByJob(jobId);
    return records.map((record) => this.toView(record, now));
  }

  async getContent(
    id: string,
    actorPermissions: readonly string[],
  ): Promise<ArtifactContent> {
    if (!actorPermissions.includes(PERMISSIONS.AUTOMATION_ARTIFACT_DOWNLOAD))
      throw new PlatformError("PERMISSION_DENIED", "没有下载产物的权限", 403);
    const record = await this.store.get(id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "产物不存在", 404);
    if (this.isExpired(record, this.now()))
      throw new PlatformError("VALIDATION_FAILED", "产物已过期", 404);
    const bytes = await this.blobs.get(record.storageKey);
    if (!bytes) throw new PlatformError("VALIDATION_FAILED", "产物已过期", 404);
    return {
      bytes,
      contentType: record.contentType,
      fileName: record.fileName,
    };
  }

  async purgeExpired(now = this.now()): Promise<number> {
    const records = await this.store.listPurgeable(now);
    const purged: string[] = [];
    for (const record of records) {
      await this.blobs.delete(record.storageKey);
      purged.push(record.id);
    }
    await this.store.markPurged(purged);
    return purged.length;
  }

  private isExpired(record: ArtifactRecord, now: Date): boolean {
    return record.storageKey === "" || record.expiresAt <= now.toISOString();
  }

  private toView(record: ArtifactRecord, now: Date): AutomationArtifact {
    return {
      id: record.id,
      jobId: record.jobId,
      taskRunId: record.taskRunId,
      kind: record.kind,
      fileName: record.fileName,
      contentType: record.contentType,
      sizeBytes: record.sizeBytes,
      status: this.isExpired(record, now) ? "expired" : "available",
      expiresAt: record.expiresAt,
      createdAt: record.createdAt,
      retentionMs: this.retentionMs,
    };
  }
}

export const createArtifactRegistry = (
  sql: Sql,
  artifactDir = DEFAULT_ARTIFACT_DIR,
  options: ArtifactRegistryOptions = {},
): ArtifactRegistry =>
  new ArtifactRegistry(
    new PostgresArtifactStore(sql),
    new FsArtifactBlobStore(artifactDir),
    options,
  );
