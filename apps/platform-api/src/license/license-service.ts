import { createPublicKey, randomUUID, type KeyObject } from "node:crypto";

import {
  LICENSE_EXPIRING_DAYS,
  LICENSE_GRACE_DAYS,
  UNLICENSED_EFFECTIVE_FEATURES,
  UNLICENSED_LIMITS,
  licenseFileSchema,
  licensePayloadSchema,
  licenseStatusSchema,
  type LicenseFeature,
  type LicensePayload,
  type LicenseState,
  type LicenseStatus,
} from "@redroid/shared";
import type { Sql } from "postgres";

import { PlatformError } from "../auth/errors.js";
import type { RequestEvidence } from "../auth/model.js";
import { jsonbParameter } from "../automation/json-value.js";
import { isoTimestamp } from "../automation/timestamps.js";
import {
  licensePastGrace,
  verifyLicenseSignature,
} from "./license-file.js";
import { LICENSE_PUBLIC_KEY_PEM } from "./public-key.js";

const DAY_MS = 86_400_000;

export function licenseState(input: {
  imported: boolean;
  signatureValid: boolean;
  deploymentMatches: boolean;
  expiresAt: string | null;
  now: Date;
}): LicenseState {
  if (!input.imported) return "unlicensed";
  if (!input.signatureValid || !input.deploymentMatches) return "invalid";
  if (input.expiresAt === null) return "valid";
  const expiry = Date.parse(input.expiresAt);
  const now = input.now.getTime();
  if (now < expiry - LICENSE_EXPIRING_DAYS * DAY_MS) return "valid";
  if (now < expiry) return "expiring";
  if (now < expiry + LICENSE_GRACE_DAYS * DAY_MS) return "grace";
  return "expired";
}

export type LicenseAuditRecord = {
  action: "system.license.import";
  targetId: string;
  metadata: { licenseId: string; edition: string; customer: string };
};

export type StoredLicenseRow = {
  licenseId: string;
  payload: unknown;
  signature: string;
  importedAt: Date;
  active: boolean;
};

export interface LicenseStore {
  deploymentId(): Promise<string>;
  loadActive(): Promise<StoredLicenseRow | null>;
  replaceActive(input: {
    payload: LicensePayload;
    signature: string;
    importedBy: string;
    actorLabel: string;
    evidence: RequestEvidence;
  }): Promise<void>;
  countMobileDevices(now: Date): Promise<number>;
}

type LicenseCache = {
  deploymentId: string;
  imported: boolean;
  signatureValid: boolean;
  deploymentMatches: boolean;
  payload: LicensePayload | null;
};

const unlicensedFeatures = (): LicenseFeature[] => [
  ...UNLICENSED_EFFECTIVE_FEATURES,
];

export class MemoryLicenseStore implements LicenseStore {
  readonly rows: StoredLicenseRow[] = [];
  readonly audits: LicenseAuditRecord[] = [];
  mobileDevices = 0;

  constructor(private readonly id: string) {}

  deploymentId(): Promise<string> {
    return Promise.resolve(this.id);
  }

  loadActive(): Promise<StoredLicenseRow | null> {
    return Promise.resolve(this.rows.find((row) => row.active) ?? null);
  }

  replaceActive(input: {
    payload: LicensePayload;
    signature: string;
    importedBy: string;
    actorLabel: string;
    evidence: RequestEvidence;
  }): Promise<void> {
    for (const row of this.rows) row.active = false;
    this.rows.push({
      licenseId: input.payload.licenseId,
      payload: input.payload,
      signature: input.signature,
      importedAt: new Date(),
      active: true,
    });
    this.audits.push({
      action: "system.license.import",
      targetId: input.payload.licenseId,
      metadata: {
        licenseId: input.payload.licenseId,
        edition: input.payload.edition,
        customer: input.payload.customer,
      },
    });
    return Promise.resolve();
  }

  countMobileDevices(): Promise<number> {
    return Promise.resolve(this.mobileDevices);
  }
}

export class PostgresLicenseStore implements LicenseStore {
  constructor(private readonly sql: Sql) {}

  async deploymentId(): Promise<string> {
    const created = randomUUID();
    await this.sql`
      INSERT INTO system_settings (key, value_json)
      VALUES (
        'platform.deploymentId',
        ${jsonbParameter(this.sql, created)}::jsonb
      )
      ON CONFLICT (key) DO NOTHING
    `;
    const [row] = await this.sql<{ value_json: unknown }[]>`
      SELECT value_json FROM system_settings WHERE key = 'platform.deploymentId'
    `;
    if (!row || typeof row.value_json !== "string")
      throw new Error("platform.deploymentId is not a UUID string");
    return row.value_json;
  }

  async loadActive(): Promise<StoredLicenseRow | null> {
    const [row] = await this.sql<
      {
        license_id: string;
        payload_json: unknown;
        signature: string;
        imported_at: Date | string;
        active: boolean;
      }[]
    >`
      SELECT license_id, payload_json, signature, imported_at, active
      FROM platform_licenses
      WHERE active = true
    `;
    if (!row) return null;
    return {
      licenseId: row.license_id,
      payload: row.payload_json,
      signature: row.signature,
      importedAt: new Date(isoTimestamp(row.imported_at)),
      active: row.active,
    };
  }

  async replaceActive(input: {
    payload: LicensePayload;
    signature: string;
    importedBy: string;
    actorLabel: string;
    evidence: RequestEvidence;
  }): Promise<void> {
    const metadata = {
      licenseId: input.payload.licenseId,
      edition: input.payload.edition,
      customer: input.payload.customer,
    };
    await this.sql.begin(async (tx) => {
      await tx`UPDATE platform_licenses SET active = false WHERE active = true`;
      await tx`
        INSERT INTO platform_licenses (
          license_id, payload_json, signature, imported_by, active
        )
        VALUES (
          ${input.payload.licenseId},
          ${jsonbParameter(tx, input.payload)}::jsonb,
          ${input.signature},
          ${input.importedBy},
          true
        )
      `;
      const [audit] = await tx<{ id: string }[]>`
        INSERT INTO platform_audit_events (
          actor_type, actor_id, actor_label, source, action, target_type, target_id,
          result, request_id, correlation_id, metadata_json, ip_hash, user_agent_summary
        )
        VALUES (
          'user',
          ${input.importedBy},
          ${input.actorLabel},
          'api',
          'system.license.import',
          'platform_license',
          ${input.payload.licenseId},
          'succeeded',
          ${input.evidence.requestId},
          ${input.evidence.correlationId},
          ${jsonbParameter(tx, metadata)}::jsonb,
          ${input.evidence.ipHash},
          ${input.evidence.userAgentSummary}
        )
        RETURNING id
      `;
      if (!audit) throw new Error("license audit insert returned no row");
      await tx`
        INSERT INTO audit_outbox (event_type, aggregate_type, aggregate_id, payload_json)
        VALUES (
          'platform.audit.created',
          'platform_audit_event',
          ${audit.id},
          ${jsonbParameter(tx, {
            auditEventId: audit.id,
            correlationId: input.evidence.correlationId,
          })}::jsonb
        )
      `;
    });
  }

  async countMobileDevices(now: Date): Promise<number> {
    const nowIso = now.toISOString();
    const [row] = await this.sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM api_tokens
      WHERE name LIKE 'mobile:%'
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ${nowIso}::timestamptz)
    `;
    return row?.n ?? 0;
  }
}

export class LicenseService {
  private cache: LicenseCache | null = null;
  private countInstances: () => Promise<number>;

  constructor(
    private readonly store: LicenseStore,
    options?: {
      publicKey?: KeyObject;
      now?: () => Date;
      countInstances?: () => Promise<number>;
    },
  ) {
    this.publicKey = options?.publicKey ?? createPublicKey(LICENSE_PUBLIC_KEY_PEM);
    this.now = options?.now ?? (() => new Date());
    this.countInstances = options?.countInstances ?? (async () => 0);
  }

  readonly publicKey: KeyObject;
  readonly now: () => Date;

  static connect(
    sql: Sql,
    options?: {
      publicKey?: KeyObject;
      now?: () => Date;
      countInstances?: () => Promise<number>;
    },
  ): LicenseService {
    return new LicenseService(new PostgresLicenseStore(sql), options);
  }

  async refresh(): Promise<void> {
    const deploymentId = await this.store.deploymentId();
    const row = await this.store.loadActive();
    if (!row) {
      this.cache = {
        deploymentId,
        imported: false,
        signatureValid: false,
        deploymentMatches: false,
        payload: null,
      };
      return;
    }
    const parsed = licensePayloadSchema.safeParse(row.payload);
    const signatureValid =
      parsed.success &&
      verifyLicenseSignature(parsed.data, row.signature, this.publicKey);
    const payload = parsed.success ? parsed.data : null;
    this.cache = {
      deploymentId,
      imported: true,
      signatureValid,
      deploymentMatches:
        payload !== null && payload.deploymentId === deploymentId,
      payload,
    };
  }

  /**
   * Public mobile-config view. Edition is omitted unless the file verified
   * for this deployment. Customer name and numeric ceilings stay out.
   */
  async licenseSummary(): Promise<{
    state: LicenseState;
    edition: LicensePayload["edition"] | null;
    features: LicenseFeature[];
  }> {
    if (!this.cache) await this.refresh();
    const view = this.view(this.now());
    return {
      state: view.state,
      edition: view.license?.edition ?? null,
      features: view.effectiveFeatures,
    };
  }

  /** Synchronous enforcement view. An empty cache is the unlicensed ceiling. */
  snapshot(now = this.now()): {
    state: LicenseState;
    effectiveLimits: { maxInstances: number; maxMobileDevices: number };
    effectiveFeatures: LicenseFeature[];
  } {
    if (!this.cache) {
      return {
        state: "unlicensed",
        effectiveLimits: {
          maxInstances: UNLICENSED_LIMITS.maxInstances,
          maxMobileDevices: UNLICENSED_LIMITS.maxMobileDevices,
        },
        effectiveFeatures: unlicensedFeatures(),
      };
    }
    return this.view(now);
  }

  assertCanCreateInstance(currentCount: number): void {
    const snap = this.snapshot();
    if (snap.state === "expired")
      throw new PlatformError(
        "LICENSE_EXPIRED",
        "授权已过期，请联系管理员续期",
        403,
      );
    if (currentCount >= snap.effectiveLimits.maxInstances)
      throw new PlatformError(
        "LICENSE_INSTANCE_LIMIT",
        "已达到授权的实例上限，请联系管理员",
        409,
      );
  }

  assertCanOpenControlSession(): void {
    if (this.snapshot().state === "expired")
      throw new PlatformError(
        "LICENSE_EXPIRED",
        "授权已过期，请联系管理员续期",
        403,
      );
  }

  countActiveMobileDevices(): Promise<number> {
    return this.store.countMobileDevices(this.now());
  }

  assertMobileAccess(activeDevices: number): void {
    const snap = this.snapshot();
    if (!snap.effectiveFeatures.includes("mobile"))
      throw new PlatformError(
        "LICENSE_FEATURE_DISABLED",
        "当前授权未包含此功能",
        403,
      );
    if (activeDevices >= snap.effectiveLimits.maxMobileDevices)
      throw new PlatformError(
        "LICENSE_MOBILE_DEVICE_LIMIT",
        "移动端登录设备数已达上限，请先在其他设备上退出或联系管理员",
        409,
      );
  }

  assertFeature(feature: LicenseFeature): void {
    if (!this.snapshot().effectiveFeatures.includes(feature))
      throw new PlatformError(
        "LICENSE_FEATURE_DISABLED",
        "当前授权未包含此功能",
        403,
      );
  }

  async status(now = this.now()): Promise<LicenseStatus> {
    if (!this.cache) await this.refresh();
    const view = this.view(now);
    const [instances, mobileDevices] = await Promise.all([
      this.countInstances(),
      this.store.countMobileDevices(now),
    ]);
    return licenseStatusSchema.parse({
      state: view.state,
      deploymentId: view.deploymentId,
      license: view.license,
      usage: { instances, mobileDevices },
      effectiveLimits: view.effectiveLimits,
      effectiveFeatures: view.effectiveFeatures,
    });
  }

  async importLicense(
    file: unknown,
    actor: { userId: string; label: string },
    evidence: RequestEvidence,
  ): Promise<LicenseStatus> {
    const parsed = licenseFileSchema.safeParse(file);
    if (!parsed.success)
      throw new PlatformError("VALIDATION_FAILED", "请求格式不正确", 400);
    if (
      !verifyLicenseSignature(
        parsed.data.payload,
        parsed.data.signature,
        this.publicKey,
      )
    )
      throw new PlatformError(
        "LICENSE_SIGNATURE_INVALID",
        "授权文件签名无效",
        400,
      );
    if (!this.cache) await this.refresh();
    const deploymentId = this.cache?.deploymentId;
    if (!deploymentId)
      throw new Error("license cache is missing a deployment id");
    if (parsed.data.payload.deploymentId !== deploymentId)
      throw new PlatformError(
        "LICENSE_DEPLOYMENT_MISMATCH",
        "授权文件不属于本部署",
        400,
      );
    if (licensePastGrace(parsed.data.payload.expiresAt, this.now()))
      throw new PlatformError(
        "LICENSE_EXPIRED",
        "授权已过期，请联系管理员续期",
        400,
      );
    await this.store.replaceActive({
      payload: parsed.data.payload,
      signature: parsed.data.signature,
      importedBy: actor.userId,
      actorLabel: actor.label,
      evidence,
    });
    await this.refresh();
    return this.status();
  }

  private view(now: Date): {
    state: LicenseState;
    deploymentId: string;
    license: LicensePayload | null;
    effectiveLimits: { maxInstances: number; maxMobileDevices: number };
    effectiveFeatures: LicenseFeature[];
  } {
    const cache = this.cache;
    if (!cache) throw new Error("license cache is empty");
    const state = licenseState({
      imported: cache.imported,
      signatureValid: cache.signatureValid,
      deploymentMatches: cache.deploymentMatches,
      expiresAt: cache.payload?.expiresAt ?? null,
      now,
    });
    const open = state === "unlicensed" || state === "invalid";
    return {
      state,
      deploymentId: cache.deploymentId,
      license: open ? null : cache.payload,
      effectiveLimits: open
        ? {
            maxInstances: UNLICENSED_LIMITS.maxInstances,
            maxMobileDevices: UNLICENSED_LIMITS.maxMobileDevices,
          }
        : {
            maxInstances: cache.payload?.maxInstances ?? UNLICENSED_LIMITS.maxInstances,
            maxMobileDevices:
              cache.payload?.maxMobileDevices ?? UNLICENSED_LIMITS.maxMobileDevices,
          },
      effectiveFeatures: open
        ? unlicensedFeatures()
        : [...(cache.payload?.features ?? unlicensedFeatures())],
    };
  }
}
