import { z } from "zod";

import {
  LICENSE_EDITIONS,
  licenseFeatureSchema,
  licenseStateSchema,
} from "./license.js";
import { workspaceCapabilitySchema } from "./phase4.js";

export const MOBILE_SCOPES = [
  "cloud:instance:list",
  "cloud:instance:view",
  "control:session:list",
  "control:session:open",
  "control:session:release-own",
  "control:screen:view",
  "control:input:send",
  "control:clipboard:read",
  "control:clipboard:write",
  "cloud:group:list",
  "control:device:reboot",
  "control:url:navigate",
  "control:app:list",
  "control:app:install",
  "control:app:launch",
  "control:app:stop",
  "control:app:uninstall",
  "control:app:clear-data",
  "control:file:upload",
  "automation:script:list",
  "automation:script:view",
  "automation:job:run",
  "automation:job:view",
  "automation:job:cancel",
  "agent:run",
  "agent:run:view",
  "dashboard:view",
  "control:session:release-any",
  "system:license:view",
] as const;

/**
 * Optional body of POST /api/v1/auth/mobile/logout. The app sends the API token
 * it holds so the server can revoke it even when the Bearer session was minted
 * by a later /auth/api-token-session exchange (only the first session of a
 * login is linked to its token through the login audit event).
 */
export const mobileLogoutRequestSchema = z
  .object({ apiToken: z.string().regex(/^rdp_[A-Za-z0-9_-]{43}$/) })
  .strict();

export const mobileLoginRequestSchema = z
  .object({
    username: z.string().min(1).max(128),
    password: z.string().min(1).max(256),
    deviceName: z.string().trim().min(1).max(64),
    platform: z.enum(["android", "ios"]),
    // Existing change-password rule is min 8. See DECISIONS-mobile.
    newPassword: z.string().min(8).max(256).optional(),
  })
  .strict();

export const mobileLoginResponseSchema = z
  .object({
    apiToken: z
      .object({
        id: z.string(),
        token: z.string(),
        expiresAt: z.string().datetime(),
      })
      .strict(),
    session: z
      .object({ token: z.string(), expiresAt: z.string().datetime() })
      .strict(),
    profile: z
      .object({
        id: z.string(),
        username: z.string(),
        displayName: z.string(),
      })
      .strict(),
  })
  .strict();

export const MOBILE_API_VERSION = 2;

export const mobileBrandingSchema = z
  .object({
    productName: z.string().trim().min(1).max(32),
    primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    logoPngBase64: z.string().max(90000).nullable(),
    privacyPolicyUrl: z.string().url().startsWith("https://").nullable(),
    termsUrl: z.string().url().startsWith("https://").nullable(),
    supportContact: z.string().trim().max(128).nullable(),
  })
  .strict();

export const DEFAULT_MOBILE_BRANDING = {
  productName: "Redroid Cloud",
  primaryColor: "#4F46E5",
  logoPngBase64: null,
  privacyPolicyUrl: null,
  termsUrl: null,
  supportContact: null,
} as const;

export const mobilePolicySchema = z
  .object({
    requireBiometric: z.boolean(),
    idleLockMinutes: z.number().int().min(1).max(120),
    watermark: z.boolean(),
    blockScreenCapture: z.boolean(),
  })
  .strict();

export const DEFAULT_MOBILE_POLICY = {
  requireBiometric: false,
  idleLockMinutes: 5,
  watermark: false,
  blockScreenCapture: false,
} as const;

export const mobileReleaseSchema = z
  .object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    buildNumber: z.number().int().min(1),
    fileName: z.string().regex(/^[A-Za-z0-9._-]+\.apk$/),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    sizeBytes: z.number().int().min(1),
    notes: z.string().max(2000),
    publishedAt: z.string().datetime(),
  })
  .strict();

export const mobileConfigSchema = z
  .object({
    apiVersion: z.number().int(),
    platformVersion: z.string(),
    minAppBuild: z.number().int().min(0),
    branding: mobileBrandingSchema,
    policy: mobilePolicySchema,
    license: z
      .object({
        state: licenseStateSchema,
        edition: z.enum(LICENSE_EDITIONS).nullable(),
        features: z.array(licenseFeatureSchema),
      })
      .strict(),
    releases: z
      .object({
        android: mobileReleaseSchema.extend({ url: z.string() }).nullable(),
      })
      .strict(),
    pairing: z.object({ enabled: z.boolean() }).strict(),
    // Control-ticket capabilities this platform can issue. The App requests a
    // capability newer than 2.0 (apps.clear-data) only when it is listed here:
    // an older platform rejects the whole ticket on an unknown value.
    controlCapabilities: z.array(workspaceCapabilitySchema),
  })
  .strict();

export const mobileTrustSchema = z
  .object({
    anchorPem: z.string().nullable(),
    anchorSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    serverSha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const mobileSettingsUpdateSchema = z
  .object({
    branding: mobileBrandingSchema,
    policy: mobilePolicySchema,
    minAppBuild: z.number().int().min(0),
  })
  .strict();

export type MobileBranding = z.infer<typeof mobileBrandingSchema>;
export type MobilePolicy = z.infer<typeof mobilePolicySchema>;
export type MobileRelease = z.infer<typeof mobileReleaseSchema>;
export type MobileConfig = z.infer<typeof mobileConfigSchema>;
export type MobileTrust = z.infer<typeof mobileTrustSchema>;
export type MobileSettingsUpdate = z.infer<typeof mobileSettingsUpdateSchema>;

export const mobilePairingCreateResponseSchema = z
  .object({
    pairingId: z.string().uuid(),
    qrUri: z.string().startsWith("rcloud://pair?"),
    expiresAt: z.string().datetime(),
  })
  .strict();

export const mobilePairingStatusSchema = z
  .object({
    pairingId: z.string().uuid(),
    status: z.enum(["pending", "consumed", "expired"]),
    deviceName: z.string().nullable(),
  })
  .strict();

export const mobilePairRequestSchema = z
  .object({
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    deviceName: z.string().trim().min(1).max(64),
    platform: z.enum(["android", "ios"]),
  })
  .strict();

export const mobileDeviceSchema = z
  .object({
    tokenId: z.string().uuid(),
    deviceName: z.string(),
    platform: z.enum(["android", "ios"]),
    createdAt: z.string().datetime(),
    lastUsedAt: z.string().datetime().nullable(),
    expiresAt: z.string().datetime(),
    current: z.boolean(),
  })
  .strict();

export type MobilePairingCreateResponse = z.infer<
  typeof mobilePairingCreateResponseSchema
>;
export type MobilePairingStatus = z.infer<typeof mobilePairingStatusSchema>;
export type MobilePairRequest = z.infer<typeof mobilePairRequestSchema>;
export type MobileDevice = z.infer<typeof mobileDeviceSchema>;

export const MOBILE_INBOX_KINDS = [
  "job.finished",
  "agent.needs_takeover",
  "agent.finished",
  "announcement",
  "license.expiring",
  "license.grace",
  "license.expired",
] as const;

export const mobileInboxItemSchema = z
  .object({
    id: z.string().max(128),
    kind: z.enum(MOBILE_INBOX_KINDS),
    title: z.string().max(120),
    body: z.string().max(500),
    createdAt: z.string().datetime(),
    severity: z.enum(["info", "success", "warning", "danger"]),
    target: z.discriminatedUnion("type", [
      z.object({ type: z.literal("job"), jobId: z.string().uuid() }).strict(),
      z
        .object({
          type: z.literal("agent_run"),
          runId: z.string().uuid(),
          instanceId: z.string(),
        })
        .strict(),
      z.object({ type: z.literal("license") }).strict(),
      z.object({ type: z.literal("none") }).strict(),
    ]),
  })
  .strict();

export const mobileInboxResponseSchema = z
  .object({
    items: z.array(mobileInboxItemSchema).max(50),
    serverTime: z.string().datetime(),
  })
  .strict();

export const mobileDiagnosticsUploadResponseSchema = z
  .object({
    id: z.string().uuid(),
    sizeBytes: z.number().int(),
    receivedAt: z.string().datetime(),
  })
  .strict();

export const mobileDiagnosticsEntrySchema = z
  .object({
    id: z.string().uuid(),
    userId: z.string().uuid(),
    username: z.string(),
    platform: z.enum(["android", "ios"]),
    appVersion: z.string(),
    note: z.string().max(500),
    sizeBytes: z.number().int(),
    receivedAt: z.string().datetime(),
  })
  .strict();

export type MobileInboxItem = z.infer<typeof mobileInboxItemSchema>;
export type MobileInboxResponse = z.infer<typeof mobileInboxResponseSchema>;
export type MobileDiagnosticsEntry = z.infer<
  typeof mobileDiagnosticsEntrySchema
>;
