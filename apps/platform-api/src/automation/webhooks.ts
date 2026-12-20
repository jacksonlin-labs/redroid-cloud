import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";

import type { Sql } from "postgres";
import {
  PERMISSIONS,
  type AutomationWebhook,
  type AutomationWebhookCreated,
  type AutomationWebhookEvent,
} from "@redroid/shared";

import { createOpaqueSecret, hashOpaqueSecret } from "../auth/crypto.js";
import { PlatformError } from "../auth/errors.js";
import { toJsonValue, jsonbParameter } from "./json-value.js";
import type { ArtifactRegistry } from "./artifacts.js";
import type { AutomationJobRecord, JobStatus } from "./types.js";
import {
  assertPublicWebhookUrl,
  type AllowedCidr,
  assertResolvedWebhookTarget,
  type DnsLookup,
} from "./webhook-url.js";
import { auditContext, type ConfigAuditContext } from "./config-audit.js";

const WEBHOOK_AAD = "automation.webhook.secret.v1";
const MAX_ATTEMPTS = 8;
const BACKOFF_CAP_MS = 300_000;
export const WEBHOOK_SIGNATURE_HEADER = "x-redroid-signature";
export const WEBHOOK_EVENT_HEADER = "x-redroid-event";
export const WEBHOOK_DELIVERY_HEADER = "x-redroid-delivery";

const ALL_EVENTS: readonly AutomationWebhookEvent[] = [
  "job.succeeded",
  "job.failed",
  "job.partial",
  "job.cancelled",
];

const JOB_EVENT: Record<
  Extract<JobStatus, "succeeded" | "failed" | "partial" | "cancelled">,
  AutomationWebhookEvent
> = {
  succeeded: "job.succeeded",
  failed: "job.failed",
  partial: "job.partial",
  cancelled: "job.cancelled",
};

export const isTerminalJobStatus = (
  status: JobStatus,
): status is keyof typeof JOB_EVENT => status in JOB_EVENT;

export const webhookBackoffMs = (attempt: number): number =>
  Math.min(1000 * 2 ** Math.max(0, attempt), BACKOFF_CAP_MS);

export const signWebhookBody = (secret: string, body: string): string =>
  `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;

export const verifyWebhookSignature = (
  secret: string,
  body: string,
  header: string | null | undefined,
): boolean => {
  if (!header) return false;
  const expected = signWebhookBody(secret, body);
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(header, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
};

const encryptionKey = (secret: string): Buffer => {
  if (secret.length < 32)
    throw new Error("webhook credential secret must be at least 32 characters");
  return createHash("sha256").update(secret, "utf8").digest();
};

export const encryptWebhookSecret = (
  plaintext: string,
  credentialSecret: string,
): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    encryptionKey(credentialSecret),
    iv,
  );
  cipher.setAAD(Buffer.from(WEBHOOK_AAD, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
};

export const decryptWebhookSecret = (
  ciphertext: string,
  credentialSecret: string,
): string => {
  const parts = ciphertext.split(":");
  const ivB64 = parts[1];
  const tagB64 = parts[2];
  const dataB64 = parts[3];
  if (parts.length !== 4 || parts[0] !== "v1" || !ivB64 || !tagB64 || !dataB64)
    throw new Error("webhook secret ciphertext is invalid");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(credentialSecret),
    Buffer.from(ivB64, "base64url"),
  );
  decipher.setAAD(Buffer.from(WEBHOOK_AAD, "utf8"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final(),
  ]).toString("utf8");
};

export type WebhookRecord = {
  id: string;
  ownerUserId: string;
  url: string;
  secretHash: string;
  secretCiphertext: string;
  events: AutomationWebhookEvent[];
  createdAt: string;
  updatedAt: string;
};

export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

export type WebhookDeliveryRecord = {
  id: string;
  webhookId: string;
  jobId: string;
  event: AutomationWebhookEvent;
  idempotencyKey: string;
  payloadJson: Record<string, unknown>;
  status: WebhookDeliveryStatus;
  attempt: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export interface WebhookStore {
  insert(record: WebhookRecord): Promise<WebhookRecord>;
  list(): Promise<WebhookRecord[]>;
  get(id: string): Promise<WebhookRecord | null>;
  delete(id: string): Promise<boolean>;
  insertDelivery(
    record: WebhookDeliveryRecord,
  ): Promise<WebhookDeliveryRecord | null>;
  listDueDeliveries(now: Date, limit: number): Promise<WebhookDeliveryRecord[]>;
  saveDelivery(record: WebhookDeliveryRecord): Promise<void>;
}

export type WebhookAuditEvent = {
  actorId: string;
  actorLabel: string;
  action: string;
  targetId: string;
  correlationId: string;
  metadata: Record<string, unknown>;
};

export interface WebhookAuditSink {
  record(event: WebhookAuditEvent): Promise<void>;
}

export class MemoryWebhookAuditSink implements WebhookAuditSink {
  readonly events: WebhookAuditEvent[] = [];
  async record(event: WebhookAuditEvent): Promise<void> {
    this.events.push(event);
  }
}

export class PostgresWebhookAuditSink implements WebhookAuditSink {
  constructor(private readonly sql: Sql) {}

  async record(event: WebhookAuditEvent): Promise<void> {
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
        'automation_webhook',
        ${event.targetId},
        'succeeded',
        ${event.correlationId},
        ${event.correlationId},
        ${jsonbParameter(this.sql, event.metadata)}::jsonb
      )
      RETURNING id
    `;
    if (!audit) throw new Error("webhook audit insert returned no row");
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

export class MemoryWebhookStore implements WebhookStore {
  readonly webhooks = new Map<string, WebhookRecord>();
  readonly deliveries = new Map<string, WebhookDeliveryRecord>();

  async insert(record: WebhookRecord): Promise<WebhookRecord> {
    this.webhooks.set(record.id, record);
    return record;
  }

  async list(): Promise<WebhookRecord[]> {
    return [...this.webhooks.values()].sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt),
    );
  }

  async get(id: string): Promise<WebhookRecord | null> {
    return this.webhooks.get(id) ?? null;
  }

  async delete(id: string): Promise<boolean> {
    return this.webhooks.delete(id);
  }

  async insertDelivery(
    record: WebhookDeliveryRecord,
  ): Promise<WebhookDeliveryRecord | null> {
    const exists = [...this.deliveries.values()].some(
      (item) => item.idempotencyKey === record.idempotencyKey,
    );
    if (exists) return null;
    this.deliveries.set(record.id, record);
    return record;
  }

  async listDueDeliveries(
    now: Date,
    limit: number,
  ): Promise<WebhookDeliveryRecord[]> {
    const iso = now.toISOString();
    return [...this.deliveries.values()]
      .filter((item) => item.status === "pending" && item.nextAttemptAt <= iso)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .slice(0, limit);
  }

  async saveDelivery(record: WebhookDeliveryRecord): Promise<void> {
    this.deliveries.set(record.id, record);
  }
}

const iso = (value: Date): string => value.toISOString();

const toView = (record: WebhookRecord): AutomationWebhook => ({
  id: record.id,
  url: record.url,
  events: record.events,
  ownerUserId: record.ownerUserId,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

const assertManage = (permissions: readonly string[]): void => {
  if (!permissions.includes(PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE))
    throw new PlatformError("PERMISSION_DENIED", "没有管理作业回调的权限", 403);
};

const requireCredential = (secret: string | undefined): string => {
  if (!secret || secret.length < 32)
    throw new PlatformError(
      "FEATURE_DISABLED",
      "作业回调密钥尚未配置",
      503,
      false,
      { feature: "automation.webhooks" },
    );
  return secret;
};

export type WebhookRegistryOptions = {
  credentialSecret?: string;
  now?: () => Date;
  /** Private ranges webhooks may target (LAN test receivers); default none. */
  allowedPrivateCidrs?: readonly AllowedCidr[];
};

export class WebhookRegistry {
  private readonly now: () => Date;

  constructor(
    private readonly store: WebhookStore,
    private readonly audit: WebhookAuditSink,
    private readonly options: WebhookRegistryOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  async list(
    actorPermissions: readonly string[],
  ): Promise<AutomationWebhook[]> {
    assertManage(actorPermissions);
    return (await this.store.list()).map(toView);
  }

  async get(
    id: string,
    actorPermissions: readonly string[],
  ): Promise<AutomationWebhook> {
    assertManage(actorPermissions);
    const record = await this.store.get(id);
    if (!record)
      throw new PlatformError("VALIDATION_FAILED", "回调不存在", 404);
    return toView(record);
  }

  async create(input: {
    actorUserId: string;
    actorLabel: string;
    actorPermissions: readonly string[];
    correlationId: string;
    url: string;
    events?: AutomationWebhookEvent[];
  }): Promise<AutomationWebhookCreated> {
    assertManage(input.actorPermissions);
    const credential = requireCredential(this.options.credentialSecret);
    const url = assertPublicWebhookUrl(
      input.url,
      this.options.allowedPrivateCidrs,
    ).toString();
    const events = input.events ?? [...ALL_EVENTS];
    const secret = createOpaqueSecret();
    const now = iso(this.now());
    const record: WebhookRecord = {
      id: randomUUID(),
      ownerUserId: input.actorUserId,
      url,
      secretHash: hashOpaqueSecret(secret),
      secretCiphertext: encryptWebhookSecret(secret, credential),
      events,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.insert(record);
    const view = toView(record);
    await this.audit.record({
      actorId: input.actorUserId,
      actorLabel: input.actorLabel,
      action: "automation.webhook.created",
      targetId: record.id,
      correlationId: input.correlationId,
      metadata: { url: view.url, events: view.events },
    });
    return { ...view, secret };
  }

  async delete(
    id: string,
    actorPermissions: readonly string[],
    by?: { actorUserId: string; audit?: ConfigAuditContext },
  ): Promise<void> {
    assertManage(actorPermissions);
    const existing = await this.store.get(id);
    const deleted = await this.store.delete(id);
    if (!deleted || !existing)
      throw new PlatformError("VALIDATION_FAILED", "回调不存在", 404);
    const actorId = by?.actorUserId ?? existing.ownerUserId;
    const context = auditContext(
      actorId,
      by?.audit,
      `webhook_${id}_${this.now().getTime()}`,
    );
    await this.audit.record({
      actorId,
      actorLabel: context.actorLabel,
      action: "automation.webhook.deleted",
      targetId: id,
      correlationId: context.correlationId,
      metadata: { url: toView(existing).url, events: existing.events },
    });
  }
}

export type WebhookFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    redirect: "error";
  },
) => Promise<{ status: number }>;

export type WebhookDispatcherOptions = {
  credentialSecret?: string;
  now?: () => Date;
  fetch?: WebhookFetch;
  lookup?: DnsLookup;
  artifacts?: ArtifactRegistry;
  maxAttempts?: number;
  /** Must match the registry's list, or a created hook is never delivered. */
  allowedPrivateCidrs?: readonly AllowedCidr[];
};

export class WebhookDispatcher {
  private running = false;
  private readonly now: () => Date;
  private readonly fetchImpl: WebhookFetch;
  private readonly lookup: DnsLookup;
  private readonly maxAttempts: number;

  constructor(
    private readonly store: WebhookStore,
    private readonly options: WebhookDispatcherOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.fetchImpl =
      options.fetch ??
      (async (url, init) => {
        const response = await fetch(url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          redirect: "error",
        });
        return { status: response.status };
      });
    this.lookup =
      options.lookup ??
      (async (hostname) => {
        const records = await dnsLookup(hostname, {
          all: true,
          verbatim: true,
        });
        return records;
      });
    this.maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  }

  async enqueueJob(job: AutomationJobRecord): Promise<number> {
    if (!isTerminalJobStatus(job.status)) return 0;
    const event = JOB_EVENT[job.status];
    const artifacts = this.options.artifacts
      ? await this.options.artifacts.list(job.id)
      : [];
    const payload = {
      event,
      jobId: job.id,
      status: job.status,
      actorUserId: job.actorUserId,
      ownerUserId: job.ownerUserId,
      finishedAt: job.finishedAt,
      artifacts: artifacts.map((item) => ({
        id: item.id,
        kind: item.kind,
        fileName: item.fileName,
      })),
    };
    const webhooks = await this.store.list();
    let created = 0;
    const stamp = iso(this.now());
    for (const webhook of webhooks) {
      if (webhook.events.length > 0 && !webhook.events.includes(event))
        continue;
      const record: WebhookDeliveryRecord = {
        id: randomUUID(),
        webhookId: webhook.id,
        jobId: job.id,
        event,
        idempotencyKey: `${webhook.id}:${job.id}:${event}`,
        payloadJson: payload,
        status: "pending",
        attempt: 0,
        nextAttemptAt: stamp,
        lastError: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      const inserted = await this.store.insertDelivery(record);
      if (inserted) created += 1;
    }
    return created;
  }

  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const due = await this.store.listDueDeliveries(this.now(), 20);
      let delivered = 0;
      for (const item of due) {
        const ok = await this.attempt(item);
        if (ok) delivered += 1;
      }
      return delivered;
    } finally {
      this.running = false;
    }
  }

  private async attempt(delivery: WebhookDeliveryRecord): Promise<boolean> {
    const webhook = await this.store.get(delivery.webhookId);
    const stamp = iso(this.now());
    if (!webhook) {
      await this.store.saveDelivery({
        ...delivery,
        status: "failed",
        lastError: "webhook missing",
        updatedAt: stamp,
      });
      return false;
    }
    const credential = this.options.credentialSecret;
    if (!credential || !webhook.secretCiphertext) {
      await this.store.saveDelivery({
        ...delivery,
        status: "failed",
        lastError: "webhook secret unavailable",
        updatedAt: stamp,
      });
      return false;
    }
    try {
      const allowed = this.options.allowedPrivateCidrs ?? [];
      const url = assertPublicWebhookUrl(webhook.url, allowed);
      await assertResolvedWebhookTarget(url, this.lookup, allowed);
      const secret = decryptWebhookSecret(webhook.secretCiphertext, credential);
      const body = JSON.stringify(delivery.payloadJson);
      const response = await this.fetchImpl(url.toString(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [WEBHOOK_SIGNATURE_HEADER]: signWebhookBody(secret, body),
          [WEBHOOK_EVENT_HEADER]: delivery.event,
          [WEBHOOK_DELIVERY_HEADER]: delivery.id,
          "idempotency-key": delivery.idempotencyKey,
        },
        body,
        redirect: "error",
      });
      if (response.status >= 200 && response.status < 300) {
        await this.store.saveDelivery({
          ...delivery,
          status: "delivered",
          attempt: delivery.attempt + 1,
          lastError: null,
          updatedAt: stamp,
        });
        return true;
      }
      throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      const attempt = delivery.attempt + 1;
      const lastError =
        error instanceof Error ? error.message.slice(0, 300) : String(error);
      const failed = attempt >= this.maxAttempts;
      const next = new Date(
        this.now().getTime() + webhookBackoffMs(attempt),
      ).toISOString();
      await this.store.saveDelivery({
        ...delivery,
        attempt,
        status: failed ? "failed" : "pending",
        nextAttemptAt: failed ? delivery.nextAttemptAt : next,
        lastError,
        updatedAt: stamp,
      });
      return false;
    }
  }
}

type WebhookRow = {
  id: string;
  owner_user_id: string;
  url: string;
  secret_hash: string;
  secret_ciphertext: string;
  events_json: unknown;
  created_at: Date | string;
  updated_at: Date | string;
};

type DeliveryRow = {
  id: string;
  webhook_id: string;
  job_id: string;
  event: string;
  idempotency_key: string;
  payload_json: Record<string, unknown>;
  status: string;
  attempt: number;
  next_attempt_at: Date | string;
  last_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const parseEvents = (value: unknown): AutomationWebhookEvent[] => {
  if (!Array.isArray(value)) return [...ALL_EVENTS];
  return value.filter(
    (item): item is AutomationWebhookEvent =>
      item === "job.succeeded" ||
      item === "job.failed" ||
      item === "job.partial" ||
      item === "job.cancelled",
  );
};

const webhookFrom = (row: WebhookRow): WebhookRecord => ({
  id: row.id,
  ownerUserId: row.owner_user_id,
  url: row.url,
  secretHash: row.secret_hash,
  secretCiphertext: row.secret_ciphertext,
  events: parseEvents(row.events_json),
  createdAt: iso(new Date(row.created_at)),
  updatedAt: iso(new Date(row.updated_at)),
});

const deliveryFrom = (row: DeliveryRow): WebhookDeliveryRecord => ({
  id: row.id,
  webhookId: row.webhook_id,
  jobId: row.job_id,
  event: row.event as AutomationWebhookEvent,
  idempotencyKey: row.idempotency_key,
  payloadJson: row.payload_json,
  status: row.status as WebhookDeliveryStatus,
  attempt: row.attempt,
  nextAttemptAt: iso(new Date(row.next_attempt_at)),
  lastError: row.last_error,
  createdAt: iso(new Date(row.created_at)),
  updatedAt: iso(new Date(row.updated_at)),
});

export class PostgresWebhookStore implements WebhookStore {
  constructor(private readonly sql: Sql) {}

  async insert(record: WebhookRecord): Promise<WebhookRecord> {
    const [row] = await this.sql<WebhookRow[]>`
      INSERT INTO automation_webhooks (
        id, owner_user_id, url, secret_hash, secret_ciphertext, events_json,
        created_at, updated_at
      )
      VALUES (
        ${record.id},
        ${record.ownerUserId},
        ${record.url},
        ${record.secretHash},
        ${record.secretCiphertext},
        ${jsonbParameter(this.sql, record.events)}::jsonb,
        ${record.createdAt}::timestamptz,
        ${record.updatedAt}::timestamptz
      )
      RETURNING id, owner_user_id, url, secret_hash, secret_ciphertext,
        events_json, created_at, updated_at
    `;
    if (!row) throw new Error("automation webhook insert returned no row");
    return webhookFrom(row);
  }

  async list(): Promise<WebhookRecord[]> {
    const rows = await this.sql<WebhookRow[]>`
      SELECT id, owner_user_id, url, secret_hash, secret_ciphertext,
        events_json, created_at, updated_at
      FROM automation_webhooks
      ORDER BY created_at ASC, id ASC
    `;
    return rows.map(webhookFrom);
  }

  async get(id: string): Promise<WebhookRecord | null> {
    const [row] = await this.sql<WebhookRow[]>`
      SELECT id, owner_user_id, url, secret_hash, secret_ciphertext,
        events_json, created_at, updated_at
      FROM automation_webhooks
      WHERE id = ${id}
    `;
    return row ? webhookFrom(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.sql<Array<{ id: string }>>`
      DELETE FROM automation_webhooks WHERE id = ${id} RETURNING id
    `;
    return rows.length > 0;
  }

  async insertDelivery(
    record: WebhookDeliveryRecord,
  ): Promise<WebhookDeliveryRecord | null> {
    const [row] = await this.sql<DeliveryRow[]>`
      INSERT INTO automation_webhook_deliveries (
        id, webhook_id, job_id, event, idempotency_key, payload_json,
        status, attempt, next_attempt_at, last_error, created_at, updated_at
      )
      VALUES (
        ${record.id},
        ${record.webhookId},
        ${record.jobId},
        ${record.event},
        ${record.idempotencyKey},
        ${jsonbParameter(this.sql, record.payloadJson)}::jsonb,
        ${record.status},
        ${record.attempt},
        ${record.nextAttemptAt}::timestamptz,
        ${record.lastError},
        ${record.createdAt}::timestamptz,
        ${record.updatedAt}::timestamptz
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id, webhook_id, job_id, event, idempotency_key, payload_json,
        status, attempt, next_attempt_at, last_error, created_at, updated_at
    `;
    return row ? deliveryFrom(row) : null;
  }

  async listDueDeliveries(
    now: Date,
    limit: number,
  ): Promise<WebhookDeliveryRecord[]> {
    const rows = await this.sql<DeliveryRow[]>`
      SELECT id, webhook_id, job_id, event, idempotency_key, payload_json,
        status, attempt, next_attempt_at, last_error, created_at, updated_at
      FROM automation_webhook_deliveries
      WHERE status = 'pending' AND next_attempt_at <= ${now.toISOString()}::timestamptz
      ORDER BY next_attempt_at ASC, id ASC
      LIMIT ${limit}
    `;
    return rows.map(deliveryFrom);
  }

  async saveDelivery(record: WebhookDeliveryRecord): Promise<void> {
    await this.sql`
      UPDATE automation_webhook_deliveries
      SET
        status = ${record.status},
        attempt = ${record.attempt},
        next_attempt_at = ${record.nextAttemptAt}::timestamptz,
        last_error = ${record.lastError},
        updated_at = ${record.updatedAt}::timestamptz
      WHERE id = ${record.id}
    `;
  }
}
