import { stat, readFile } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_MOBILE_BRANDING,
  DEFAULT_MOBILE_POLICY,
  MOBILE_API_VERSION,
  UNLICENSED_EFFECTIVE_FEATURES,
  mobileBrandingSchema,
  mobileConfigSchema,
  mobilePolicySchema,
  mobileReleaseSchema,
  mobileSettingsUpdateSchema,
  workspaceCapabilitySchema,
  type LicenseFeature,
  type MobileBranding,
  type MobileConfig,
  type MobilePolicy,
  type MobileRelease,
  type MobileSettingsUpdate,
} from "@redroid/shared";
import type { Sql, TransactionSql } from "postgres";

import { jsonbParameter } from "../automation/json-value.js";
import { PlatformError } from "../auth/errors.js";
import type { RequestEvidence } from "../auth/model.js";
import type { LicenseService } from "../license/license-service.js";

/** Delivered platform release. package.json stays 0.0.0 until a release cut. */
export const MOBILE_PLATFORM_VERSION = "1.3.0";

const PNG_MAGIC = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const LOGO_MAX_BYTES = 64 * 1024;
const LOGO_MAX_EDGE = 512;

export type MobileSettingsSnapshot = {
  branding: unknown;
  policy: unknown;
  minAppBuild: unknown;
};

export type MobileSettingsSave = {
  branding: MobileBranding;
  policy: MobilePolicy;
  minAppBuild: number;
  actor: { userId: string; label: string };
  evidence: RequestEvidence;
};

export interface MobileSettingsStore {
  load(): Promise<MobileSettingsSnapshot>;
  save(input: MobileSettingsSave): Promise<void>;
}

export class MemoryMobileSettingsStore implements MobileSettingsStore {
  branding: unknown = null;
  policy: unknown = null;
  minAppBuild: unknown = null;
  readonly audits: { action: string; metadata: Record<string, unknown> }[] = [];

  load(): Promise<MobileSettingsSnapshot> {
    return Promise.resolve({
      branding: this.branding,
      policy: this.policy,
      minAppBuild: this.minAppBuild,
    });
  }

  save(input: MobileSettingsSave): Promise<void> {
    this.branding = input.branding;
    this.policy = input.policy;
    this.minAppBuild = input.minAppBuild;
    this.audits.push({
      action: "system.mobile.settings.update",
      metadata: {
        productName: input.branding.productName,
        minAppBuild: input.minAppBuild,
      },
    });
    return Promise.resolve();
  }
}

export class PostgresMobileSettingsStore implements MobileSettingsStore {
  constructor(private readonly sql: Sql) {}

  async load(): Promise<MobileSettingsSnapshot> {
    const rows = await this.sql<{ key: string; value_json: unknown }[]>`
      SELECT key, value_json FROM system_settings
      WHERE key IN ('mobile.branding', 'mobile.policy', 'mobile.minAppBuild')
    `;
    const byKey = new Map(rows.map((row) => [row.key, row.value_json]));
    return {
      branding: byKey.get("mobile.branding") ?? null,
      policy: byKey.get("mobile.policy") ?? null,
      minAppBuild: byKey.get("mobile.minAppBuild") ?? null,
    };
  }

  async save(input: MobileSettingsSave): Promise<void> {
    const metadata = {
      productName: input.branding.productName,
      minAppBuild: input.minAppBuild,
    };
    await this.sql.begin(async (tx) => {
      await upsertSetting(tx, "mobile.branding", input.branding, input.actor.userId);
      await upsertSetting(tx, "mobile.policy", input.policy, input.actor.userId);
      await upsertSetting(
        tx,
        "mobile.minAppBuild",
        input.minAppBuild,
        input.actor.userId,
      );
      const [audit] = await tx<{ id: string }[]>`
        INSERT INTO platform_audit_events (
          actor_type, actor_id, actor_label, source, action, target_type, target_id,
          result, request_id, correlation_id, metadata_json, ip_hash, user_agent_summary
        )
        VALUES (
          'user',
          ${input.actor.userId},
          ${input.actor.label},
          'api',
          'system.mobile.settings.update',
          'system_settings',
          'mobile.settings',
          'succeeded',
          ${input.evidence.requestId},
          ${input.evidence.correlationId},
          ${jsonbParameter(tx, metadata)}::jsonb,
          ${input.evidence.ipHash},
          ${input.evidence.userAgentSummary}
        )
        RETURNING id
      `;
      if (!audit) throw new Error("mobile settings audit insert returned no row");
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
}

async function upsertSetting(
  sql: TransactionSql,
  key: string,
  value: unknown,
  userId: string,
): Promise<void> {
  await sql`
    INSERT INTO system_settings (key, value_json, updated_by)
    VALUES (${key}, ${jsonbParameter(sql, value)}::jsonb, ${userId})
    ON CONFLICT (key) DO UPDATE SET
      value_json = EXCLUDED.value_json,
      updated_by = EXCLUDED.updated_by,
      updated_at = now()
  `;
}

export function assertPngLogo(logoPngBase64: string | null): void {
  if (logoPngBase64 === null) return;
  const bytes = Buffer.from(logoPngBase64, "base64");
  if (
    bytes.length < 33 ||
    !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC) ||
    bytes.subarray(12, 16).toString("ascii") !== "IHDR"
  )
    throw new PlatformError("VALIDATION_FAILED", "Logo 必须是 PNG", 400);
  if (bytes.length > LOGO_MAX_BYTES)
    throw new PlatformError("VALIDATION_FAILED", "Logo 不能超过 64 KB", 400);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (
    width < 1 ||
    height < 1 ||
    width > LOGO_MAX_EDGE ||
    height > LOGO_MAX_EDGE
  )
    throw new PlatformError(
      "VALIDATION_FAILED",
      "Logo 尺寸不能超过 512×512",
      400,
    );
}

export class MobileConfigService {
  readonly diagnosticsDir: string;

  constructor(
    private readonly options: {
      store: MobileSettingsStore;
      license?: LicenseService;
      releasesDir: string;
      diagnosticsDir: string;
      platformVersion?: string;
      warn?: (message: string) => void;
    },
  ) {
    this.diagnosticsDir = options.diagnosticsDir;
  }

  async config(): Promise<MobileConfig> {
    const stored = await this.options.store.load();
    const license = this.options.license
      ? await this.options.license.licenseSummary()
      : {
          state: "unlicensed" as const,
          edition: null,
          features: [...UNLICENSED_EFFECTIVE_FEATURES],
        };
    const branding = license.features.includes("branding")
      ? parsedBranding(stored.branding)
      : { ...DEFAULT_MOBILE_BRANDING };
    const policy = effectivePolicy(stored.policy, license.features);
    const minAppBuild = parsedMinAppBuild(stored.minAppBuild);
    return mobileConfigSchema.parse({
      apiVersion: MOBILE_API_VERSION,
      platformVersion:
        this.options.platformVersion ?? MOBILE_PLATFORM_VERSION,
      minAppBuild,
      branding,
      policy,
      license: {
        state: license.state,
        edition: license.edition,
        features: license.features,
      },
      releases: {
        android: await readAndroidRelease(
          this.options.releasesDir,
          this.options.warn ?? defaultWarn,
        ),
      },
      pairing: { enabled: license.features.includes("mobile") },
      controlCapabilities: workspaceCapabilitySchema.options,
    });
  }

  async settings(): Promise<MobileSettingsUpdate> {
    const stored = await this.options.store.load();
    return mobileSettingsUpdateSchema.parse({
      branding: parsedBranding(stored.branding),
      policy: parsedPolicy(stored.policy),
      minAppBuild: parsedMinAppBuild(stored.minAppBuild),
    });
  }

  async updateSettings(
    body: MobileSettingsUpdate,
    actor: { userId: string; label: string },
    evidence: RequestEvidence,
  ): Promise<MobileSettingsUpdate> {
    const parsed = mobileSettingsUpdateSchema.parse(body);
    assertPngLogo(parsed.branding.logoPngBase64);
    await this.options.store.save({
      branding: parsed.branding,
      policy: parsed.policy,
      minAppBuild: parsed.minAppBuild,
      actor,
      evidence,
    });
    return parsed;
  }
}

function parsedBranding(value: unknown): MobileBranding {
  const parsed = mobileBrandingSchema.safeParse(value);
  return parsed.success ? parsed.data : { ...DEFAULT_MOBILE_BRANDING };
}

function parsedPolicy(value: unknown): MobilePolicy {
  const parsed = mobilePolicySchema.safeParse(value);
  return parsed.success ? parsed.data : { ...DEFAULT_MOBILE_POLICY };
}

function effectivePolicy(
  value: unknown,
  features: readonly LicenseFeature[],
): MobilePolicy {
  const policy = parsedPolicy(value);
  if (features.includes("security")) return policy;
  return {
    ...policy,
    requireBiometric: false,
    watermark: false,
    blockScreenCapture: false,
  };
}

function parsedMinAppBuild(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

async function readAndroidRelease(
  releasesDir: string,
  warn: (message: string) => void,
): Promise<(MobileRelease & { url: string }) | null> {
  const manifestPath = path.join(releasesDir, "manifest.json");
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch {
    warn("mobile release manifest is missing");
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    warn("mobile release manifest is not JSON");
    return null;
  }
  if (!isRecord(json) || json.schema !== 1 || !("android" in json)) {
    warn("mobile release manifest does not match the contract");
    return null;
  }
  const android = mobileReleaseSchema.safeParse(json.android);
  if (!android.success) {
    warn("mobile release manifest does not match the contract");
    return null;
  }
  const fileName = android.data.fileName;
  const apkPath = path.join(releasesDir, fileName);
  try {
    const info = await stat(apkPath);
    if (info.size !== android.data.sizeBytes) {
      warn("mobile release file size does not match the manifest");
      return null;
    }
  } catch {
    warn("mobile release file is missing");
    return null;
  }
  return {
    ...android.data,
    url: `/downloads/mobile/${fileName}`,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultWarn(message: string): void {
  process.stdout.write(
    `${JSON.stringify({ event: "mobile.release.unavailable", message })}\n`,
  );
}
