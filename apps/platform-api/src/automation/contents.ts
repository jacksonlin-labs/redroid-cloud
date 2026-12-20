/**
 * Automation content: files uploaded to the platform for jobs.
 *
 * Content uploaded through a workspace belongs to that control session and
 * serial on the bridge, so a batch install could only ever succeed on the one
 * device it was uploaded from. These uploads belong to a user instead. The
 * bytes stay on disk under the artifact directory (the one path both the API
 * and the worker may write); the worker streams them to the bridge once per
 * target device at execution time.
 */

import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { Sql } from "postgres";

import { PlatformError } from "../auth/errors.js";
import { DEFAULT_ARTIFACT_DIR } from "./artifacts.js";
import { isoTimestamp } from "./timestamps.js";

export const CONTENT_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const DEFAULT_CONTENT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const CONTENT_SUBDIR = "contents";
// Every APK is a ZIP archive; rejecting anything else up front turns a
// guaranteed "pm install" failure on N devices into one clear upload error.
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export type AutomationContentKind = "apk" | "file";

export type AutomationContentRecord = {
  id: string;
  ownerUserId: string;
  kind: AutomationContentKind;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  expiresAt: string;
  createdAt: string;
};

export type AutomationContent = Omit<AutomationContentRecord, "storageKey">;

export interface ContentMetadataStore {
  insert(record: AutomationContentRecord): Promise<void>;
  get(id: string): Promise<AutomationContentRecord | null>;
  listByOwner(ownerUserId: string): Promise<AutomationContentRecord[]>;
  listExpired(now: Date): Promise<AutomationContentRecord[]>;
  delete(id: string): Promise<void>;
}

export const sanitizeContentFileName = (name: string): string => {
  const base = name.split(/[\\/]/).pop()?.trim() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 255);
  return cleaned === "" ? "upload.bin" : cleaned;
};

export class MemoryContentStore implements ContentMetadataStore {
  readonly records = new Map<string, AutomationContentRecord>();

  async insert(record: AutomationContentRecord): Promise<void> {
    this.records.set(record.id, { ...record });
  }

  async get(id: string): Promise<AutomationContentRecord | null> {
    return this.records.get(id) ?? null;
  }

  async listByOwner(ownerUserId: string): Promise<AutomationContentRecord[]> {
    return [...this.records.values()]
      .filter((record) => record.ownerUserId === ownerUserId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listExpired(now: Date): Promise<AutomationContentRecord[]> {
    return [...this.records.values()].filter(
      (record) => Date.parse(record.expiresAt) <= now.getTime(),
    );
  }

  async delete(id: string): Promise<void> {
    this.records.delete(id);
  }
}

type ContentRow = {
  id: string;
  owner_user_id: string;
  kind: AutomationContentKind;
  file_name: string;
  size_bytes: number | string;
  sha256: string;
  storage_key: string;
  expires_at: Date | string;
  created_at: Date | string;
};

const isoOf = isoTimestamp;

const recordFrom = (row: ContentRow): AutomationContentRecord => ({
  id: row.id,
  ownerUserId: row.owner_user_id,
  kind: row.kind,
  fileName: row.file_name,
  sizeBytes: Number(row.size_bytes),
  sha256: row.sha256.trim(),
  storageKey: row.storage_key,
  expiresAt: isoOf(row.expires_at),
  createdAt: isoOf(row.created_at),
});

export class PostgresContentStore implements ContentMetadataStore {
  constructor(private readonly sql: Sql) {}

  async insert(record: AutomationContentRecord): Promise<void> {
    await this.sql`
      INSERT INTO automation_contents (
        id, owner_user_id, kind, file_name, size_bytes, sha256, storage_key,
        expires_at, created_at
      )
      VALUES (
        ${record.id}, ${record.ownerUserId}, ${record.kind}, ${record.fileName},
        ${record.sizeBytes}, ${record.sha256}, ${record.storageKey},
        ${record.expiresAt}::timestamptz, ${record.createdAt}::timestamptz
      )
    `;
  }

  async get(id: string): Promise<AutomationContentRecord | null> {
    const [row] = await this.sql<ContentRow[]>`
      SELECT id, owner_user_id, kind, file_name, size_bytes, sha256,
        storage_key, expires_at, created_at
      FROM automation_contents
      WHERE id = ${id}
    `;
    return row ? recordFrom(row) : null;
  }

  async listByOwner(ownerUserId: string): Promise<AutomationContentRecord[]> {
    const rows = await this.sql<ContentRow[]>`
      SELECT id, owner_user_id, kind, file_name, size_bytes, sha256,
        storage_key, expires_at, created_at
      FROM automation_contents
      WHERE owner_user_id = ${ownerUserId}
      ORDER BY created_at DESC
      LIMIT 200
    `;
    return rows.map(recordFrom);
  }

  async listExpired(now: Date): Promise<AutomationContentRecord[]> {
    const rows = await this.sql<ContentRow[]>`
      SELECT id, owner_user_id, kind, file_name, size_bytes, sha256,
        storage_key, expires_at, created_at
      FROM automation_contents
      WHERE expires_at <= ${now.toISOString()}::timestamptz
    `;
    return rows.map(recordFrom);
  }

  async delete(id: string): Promise<void> {
    await this.sql`DELETE FROM automation_contents WHERE id = ${id}`;
  }
}

export type ContentRegistryOptions = {
  now?: () => Date;
  retentionMs?: number;
  maxBytes?: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isAutomationContentId = (value: string): boolean =>
  UUID.test(value);

const unavailable = (id: string) =>
  new PlatformError(
    "CONTENT_RETENTION_EXPIRED",
    "自动化内容不存在或已过期，请重新上传",
    404,
    false,
    { contentId: id },
  );

export class AutomationContentRegistry {
  private readonly now: () => Date;
  private readonly retentionMs: number;
  readonly maxBytes: number;
  private readonly root: string;

  constructor(
    private readonly store: ContentMetadataStore,
    artifactDir: string,
    options: ContentRegistryOptions = {},
  ) {
    this.root = resolve(artifactDir, CONTENT_SUBDIR);
    this.now = options.now ?? (() => new Date());
    this.retentionMs = options.retentionMs ?? CONTENT_RETENTION_MS;
    this.maxBytes = options.maxBytes ?? DEFAULT_CONTENT_MAX_BYTES;
  }

  private pathFor(storageKey: string): string {
    if (!isAutomationContentId(storageKey))
      throw new Error("invalid content storage key");
    return join(this.root, storageKey);
  }

  async upload(input: {
    ownerUserId: string;
    kind: AutomationContentKind;
    fileName: string;
    source: Readable | AsyncIterable<Uint8Array>;
    declaredBytes?: number;
  }): Promise<AutomationContent> {
    if (
      input.declaredBytes !== undefined &&
      input.declaredBytes > this.maxBytes
    )
      throw this.tooLarge();
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const target = this.pathFor(id);
    const partial = `${target}.part`;
    const hash = createHash("sha256");
    const head: Buffer[] = [];
    let headBytes = 0;
    let size = 0;
    const maxBytes = this.maxBytes;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > maxBytes) {
          callback(
            new PlatformError(
              "CONTENT_TOO_LARGE",
              `上传内容超过上限 ${maxBytes} 字节`,
              400,
            ),
          );
          return;
        }
        if (headBytes < ZIP_MAGIC.length) {
          head.push(chunk.subarray(0, ZIP_MAGIC.length - headBytes));
          headBytes += Math.min(chunk.length, ZIP_MAGIC.length - headBytes);
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.from(input.source),
        meter,
        createWriteStream(partial, { mode: 0o600, flags: "wx" }),
      );
      if (size === 0)
        throw new PlatformError("UPLOAD_INVALID", "上传内容为空", 400);
      if (
        input.kind === "apk" &&
        !Buffer.concat(head).subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)
      )
        throw new PlatformError(
          "UPLOAD_INVALID",
          "不是有效的 APK（缺少 ZIP 文件头）",
          400,
        );
      await rename(partial, target);
    } catch (error) {
      await unlink(partial).catch(() => undefined);
      throw error;
    }
    const createdAt = this.now();
    const record: AutomationContentRecord = {
      id,
      ownerUserId: input.ownerUserId,
      kind: input.kind,
      fileName: sanitizeContentFileName(input.fileName),
      sizeBytes: size,
      sha256: hash.digest("hex"),
      storageKey: id,
      expiresAt: new Date(createdAt.getTime() + this.retentionMs).toISOString(),
      createdAt: createdAt.toISOString(),
    };
    try {
      await this.store.insert(record);
    } catch (error) {
      await unlink(target).catch(() => undefined);
      throw error;
    }
    return this.view(record);
  }

  private tooLarge() {
    return new PlatformError(
      "CONTENT_TOO_LARGE",
      `上传内容超过上限 ${this.maxBytes} 字节`,
      400,
    );
  }

  /**
   * Content a job may use: it exists, has not expired, and — when an owner is
   * given — belongs to them. A miss and a foreign id look the same, so ids of
   * other users' uploads are not confirmed.
   */
  async require(
    id: string,
    ownerUserId?: string,
  ): Promise<AutomationContentRecord> {
    if (!isAutomationContentId(id)) throw unavailable(id);
    const record = await this.store.get(id.toLowerCase());
    if (
      !record ||
      Date.parse(record.expiresAt) <= this.now().getTime() ||
      (ownerUserId !== undefined && record.ownerUserId !== ownerUserId)
    )
      throw unavailable(id);
    return record;
  }

  /** Whether id names platform content at all, expired or not. */
  async isPlatformContent(id: string): Promise<boolean> {
    if (!isAutomationContentId(id)) return false;
    return (await this.store.get(id.toLowerCase())) !== null;
  }

  openStream(record: AutomationContentRecord): Readable {
    return createReadStream(this.pathFor(record.storageKey));
  }

  async list(ownerUserId: string): Promise<AutomationContent[]> {
    return (await this.store.listByOwner(ownerUserId)).map((record) =>
      this.view(record),
    );
  }

  async delete(id: string, ownerUserId: string): Promise<AutomationContent> {
    const record = await this.require(id, ownerUserId).catch(async () => {
      // An expired upload the owner still sees in the list can be deleted.
      const found = isAutomationContentId(id)
        ? await this.store.get(id.toLowerCase())
        : null;
      if (!found || found.ownerUserId !== ownerUserId) throw unavailable(id);
      return found;
    });
    await this.store.delete(record.id);
    await unlink(this.pathFor(record.storageKey)).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    return this.view(record);
  }

  async purgeExpired(now = this.now()): Promise<number> {
    const expired = await this.store.listExpired(now);
    for (const record of expired) {
      await this.store.delete(record.id);
      await unlink(this.pathFor(record.storageKey)).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
    }
    return expired.length;
  }

  private view(record: AutomationContentRecord): AutomationContent {
    const { storageKey: _storageKey, ...content } = record;
    return content;
  }
}

export const createContentRegistry = (
  sql: Sql,
  artifactDir = DEFAULT_ARTIFACT_DIR,
  options: ContentRegistryOptions = {},
): AutomationContentRegistry =>
  new AutomationContentRegistry(
    new PostgresContentStore(sql),
    artifactDir,
    options,
  );
