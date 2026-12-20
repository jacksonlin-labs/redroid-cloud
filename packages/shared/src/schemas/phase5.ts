import { z } from "zod";

import { profileSchema } from "./profile.js";

export const apiTokenCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(128),
    // Room for every permission code: an admin's "same as my account"
    // token carries the whole catalog (115 codes), and 64 refused it.
    scopes: z.array(z.string().trim().min(1).max(128)).min(1).max(512),
    expiresAt: z.string().datetime({ offset: true }).nullable().default(null),
  })
  .strict();

export const apiTokenSummarySchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    prefix: z.string(),
    scopes: z.array(z.string()),
    expiresAt: z.string().datetime({ offset: true }).nullable(),
    lastUsedAt: z.string().datetime({ offset: true }).nullable(),
    revokedAt: z.string().datetime({ offset: true }).nullable(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const apiTokenCreatedSchema = apiTokenSummarySchema
  .extend({ token: z.string().min(32) })
  .strict();

export const preferenceSchema = z
  .object({
    locale: z.enum(["zh-CN", "en-US"]),
    theme: z.enum(["light", "dark", "system"]),
    density: z.enum(["comfortable", "compact"]),
  })
  .strict();

export const announcementSchema = z
  .object({
    enabled: z.boolean(),
    severity: z.enum(["info", "warning", "critical"]),
    title: z.string().max(128),
    body: z.string().max(2000),
    updatedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type ApiTokenCreate = z.infer<typeof apiTokenCreateSchema>;
export type ApiTokenSummary = z.infer<typeof apiTokenSummarySchema>;
export type Preference = z.infer<typeof preferenceSchema>;

/**
 * How long a remote ADB endpoint is offered for. The platform's reconciler
 * enforces it and closes the endpoint when it lapses; STF's own timer
 * (`STF_CONNECT_EXPIRY_MS`) is only a backstop set far beyond it. Eight hours
 * is a working day — the point of the setting is that five minutes was never
 * one. Endpoints pinned 「永久」 ignore it.
 */
export const adbLeaseSettingsSchema = z
  .object({
    maxTtlSeconds: z
      .number()
      .int()
      .min(60)
      .max(24 * 3600)
      .default(8 * 3600),
    allowRenew: z.boolean().default(true),
  })
  .strict();

export const systemSettingsSchema = z
  .object({
    adbLease: adbLeaseSettingsSchema,
    updatedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export const systemSettingsUpdateSchema = z
  .object({ adbLease: adbLeaseSettingsSchema })
  .strict();

export const remoteAdbEndpointSchema = z
  .object({
    /** `host:port`, ready for `adb connect`. */
    endpoint: z.string().min(1).max(2048),
    serial: z.string().min(1),
    openedAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type AdbLeaseSettings = z.infer<typeof adbLeaseSettingsSchema>;
export type SystemSettings = z.infer<typeof systemSettingsSchema>;
export type RemoteAdbEndpoint = z.infer<typeof remoteAdbEndpointSchema>;

/**
 * What a CLI gets back when it trades an API token for a session. The session
 * token is returned in the body, not a cookie, because the caller has no
 * cookie jar; it is sent as `Authorization: Bearer` afterwards.
 */
export const apiTokenSessionSchema = z
  .object({
    sessionToken: z.string().min(32),
    expiresAt: z.string().datetime({ offset: true }),
    profile: profileSchema,
  })
  .strict();

export type ApiTokenSession = z.infer<typeof apiTokenSessionSchema>;

/**
 * The device behind an endpoint, as an Agent needs it: which Android, and the
 * real display size its tap coordinates must be computed against. Null when
 * the Controller did not answer; each field is null when it is not recorded.
 */
export const remoteAdbDeviceSchema = z
  .object({
    displayName: z.string().min(1),
    androidRelease: z.string().nullable(),
    apiLevel: z.number().int().nullable(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    dpi: z.number().int().nullable(),
  })
  .strict();

/** Live state of one control session's remote ADB endpoint, read from STF. */
export const remoteAdbStateSchema = z.discriminatedUnion("open", [
  z.object({ open: z.literal(false), serial: z.string().min(1) }).strict(),
  z
    .object({
      open: z.literal(true),
      serial: z.string().min(1),
      endpoint: z.string().min(1).max(2048),
      observedAt: z.string().datetime({ offset: true }),
      expiresAt: z.string().datetime({ offset: true }).nullable(),
      /** Pinned open: `expiresAt` is not enforced while this is true. */
      permanent: z.boolean(),
      device: remoteAdbDeviceSchema.nullable(),
    })
    .strict(),
]);

export const remoteAdbPermanentSchema = z
  .object({ permanent: z.boolean() })
  .strict();

export const remoteAdbListSchema = z
  .object({
    endpoints: z.array(
      z
        .object({
          sessionId: z.uuid(),
          instanceId: z.string().min(1),
          serial: z.string().min(1),
          endpoint: z.string().min(1).max(2048),
          ownerRef: z.string().nullable(),
          observedAt: z.string().datetime({ offset: true }),
          openedAt: z.string().datetime({ offset: true }).nullable(),
          expiresAt: z.string().datetime({ offset: true }).nullable(),
          permanent: z.boolean(),
          device: remoteAdbDeviceSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export type RemoteAdbState = z.infer<typeof remoteAdbStateSchema>;
export type RemoteAdbList = z.infer<typeof remoteAdbListSchema>;
export type RemoteAdbDevice = z.infer<typeof remoteAdbDeviceSchema>;
