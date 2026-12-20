import { z } from "zod";

import {
  stfDeviceSchema,
  stfFreshnessSchema,
  type StfDevice,
  type StfProbeContext,
} from "./rest.js";

export const stfStableErrorCodeSchema = z.enum([
  "STF_UNAVAILABLE",
  "STF_DEVICE_NOT_PRESENT",
  "STF_DEVICE_NOT_READY",
  "STF_DEVICE_IN_USE",
  "STF_OWNER_MISMATCH",
  "GROUP_NOT_FOUND",
  "GROUP_PROTECTED",
  "GROUP_SCHEDULE_CONFLICT",
  "GROUP_ACTIVE_BOOKING",
  "SHADOW_IDENTITY_UNAVAILABLE",
  "CAPABILITY_UNSUPPORTED",
  "EXTERNAL_STATE_UNKNOWN",
  "RECONCILE_REQUIRED",
  "VALIDATION_FAILED",
]);

export type StfStableErrorCode = z.infer<typeof stfStableErrorCodeSchema>;

export class StfContractError extends Error {
  constructor(
    readonly code: StfStableErrorCode,
    message: string,
    readonly status: number,
    readonly retryable = false,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "StfContractError";
  }
}

export const stfIdentitySchema = z
  .object({
    email: z.email(),
    name: z.string().min(1).max(128),
    privilege: z.enum(["user", "admin", "root"]).or(z.literal("unknown")),
    status: z.enum(["active", "disabled"]),
    observedAt: z.iso.datetime(),
  })
  .strict();

export const stfAccessTokenSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
  })
  .strict();

export const stfSecretTokenSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    value: z.string().min(16),
  })
  .strict();

export const stfAdbPublicKeySchema = z
  .object({
    publicKey: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9+/=]{500,2048}(?:\s+\S.*)?$/)
      .max(16_384),
    title: z.string().trim().min(1).max(128),
  })
  .strict();

/**
 * Which backend serves each message group and who holds the lease
 * (docs/platform/stf-retirement/03 §3.1). Optional so an older bridge that
 * does not report it still parses; absent means all STF.
 */
export const bridgeDeviceBackendSchema = z
  .object({
    commands: z.enum(["stf", "native"]),
    screen: z.enum(["stf", "native"]),
    remoteAdb: z.enum(["stf", "native"]),
    lease: z.enum(["stf", "platform"]),
    remoteAdbPorts: z
      .object({
        min: z.number().int().min(1024).max(65535),
        max: z.number().int().min(1024).max(65535),
      })
      .strict()
      .nullable(),
  })
  .strict();

/**
 * `GET /internal/v1/capabilities` (03 §3.1). SR-T38 dropped `identities`,
 * `accessTokens` and `controlAcquireRelease`: they described the STF shadow
 * identities and the STF lease, both gone with SR-T37 (03 §10).
 */
export const bridgeCapabilitiesSchema = z
  .object({
    contractVersion: z.literal("3.7.9"),
    devices: z.literal("supported"),
    groups: z.literal("supported"),
    adbPublicKeyAdd: z.literal("supported"),
    adbPublicKeyListDelete: z.literal("adapter-limited"),
    dataPlane: z.enum(["phase4-disabled", "redroid-control-v1"]),
    observedAt: z.iso.datetime(),
    deviceBackend: bridgeDeviceBackendSchema.optional(),
  })
  .strict();

export const bridgeHealthSchema = z
  .object({
    status: z.enum(["healthy", "degraded", "unavailable"]),
    stfVersion: z.literal("3.7.9"),
    circuit: z.enum(["closed", "open", "half-open"]),
    consecutiveFailures: z.number().int().nonnegative(),
    lastSuccessAt: z.iso.datetime().nullable(),
    checkedAt: z.iso.datetime(),
  })
  .strict();

export const stfBatchDeviceStatusRequestSchema = z
  .object({ serials: z.array(z.string().min(1)).min(1).max(500) })
  .strict();

export const stfBatchDeviceStatusSchema = z
  .object({
    devices: z.array(stfDeviceSchema),
    missingSerials: z.array(z.string().min(1)),
    observedAt: z.iso.datetime(),
    freshness: stfFreshnessSchema,
  })
  .strict();

export const stfAcquireRequestSchema = z
  .object({
    identityEmail: z.email(),
    serial: z.string().min(1),
    timeoutMs: z.number().int().positive().max(86_400_000).optional(),
  })
  .strict();

export const stfControlLeaseSchema = z
  .object({
    bridgeRef: z.string().min(1),
    identityEmail: z.email(),
    serial: z.string().min(1),
    ownerConfirmed: z.literal(true),
    acquiredAt: z.iso.datetime(),
  })
  .strict();

export const stfReleaseRequestSchema = z
  .object({ identityEmail: z.email(), serial: z.string().min(1) })
  .strict();

/**
 * Opening the remote ADB endpoint takes the same shape as releasing a device:
 * it is an action on the pair (identity, device), not on a console session.
 * STF refuses with 403 unless that identity currently controls the device,
 * which is the invariant that keeps a lease from outliving its ownership.
 */
export const stfRemoteConnectRequestSchema = stfReleaseRequestSchema;

export const stfRemoteConnectSchema = z
  .object({
    /** `host:port` for `adb connect`; STF calls it remoteConnectUrl. */
    endpoint: z.string().min(1).max(2048),
    serial: z.string().min(1),
    identityEmail: z.email(),
    openedAt: z.iso.datetime(),
  })
  .strict();

export interface StfIdentityAdapter {
  listIdentities(context: StfProbeContext): Promise<readonly StfIdentity[]>;
  getIdentity(email: string, context: StfProbeContext): Promise<StfIdentity>;
  ensureIdentity(
    input: { readonly email: string; readonly name: string },
    context: StfProbeContext,
  ): Promise<StfIdentity>;
  disableIdentity(email: string, context: StfProbeContext): Promise<void>;
}

export interface StfTokenAdapter {
  listTokens(
    email: string,
    context: StfProbeContext,
  ): Promise<readonly StfAccessToken[]>;
  createToken(
    email: string,
    title: string,
    context: StfProbeContext,
  ): Promise<StfSecretToken>;
  revokeToken(
    email: string,
    tokenId: string,
    context: StfProbeContext,
  ): Promise<void>;
  revokeAllTokens(email: string, context: StfProbeContext): Promise<void>;
}

export interface StfKeyAdapter {
  addPublicKey(
    identityToken: string,
    input: StfAdbPublicKey,
    context: StfProbeContext,
  ): Promise<void>;
}

export interface StfControlAdapter {
  acquire(
    input: StfAcquireRequest,
    context: StfProbeContext,
  ): Promise<StfControlLease>;
  release(input: StfReleaseRequest, context: StfProbeContext): Promise<void>;
  forceRelease(
    input: StfReleaseRequest,
    context: StfProbeContext,
  ): Promise<void>;
  openRemoteConnect(
    input: StfRemoteConnectRequest,
    context: StfProbeContext,
  ): Promise<StfRemoteConnect>;
  closeRemoteConnect(
    input: StfRemoteConnectRequest,
    context: StfProbeContext,
  ): Promise<void>;
}

export type StfIdentity = z.infer<typeof stfIdentitySchema>;
export type StfAccessToken = z.infer<typeof stfAccessTokenSchema>;
export type StfSecretToken = z.infer<typeof stfSecretTokenSchema>;
export type StfAdbPublicKey = z.infer<typeof stfAdbPublicKeySchema>;
export type BridgeDeviceBackend = z.infer<typeof bridgeDeviceBackendSchema>;
export type BridgeCapabilities = z.infer<typeof bridgeCapabilitiesSchema>;
export type BridgeHealth = z.infer<typeof bridgeHealthSchema>;
export type StfBatchDeviceStatus = z.infer<typeof stfBatchDeviceStatusSchema>;
export type StfAcquireRequest = z.infer<typeof stfAcquireRequestSchema>;
export type StfControlLease = z.infer<typeof stfControlLeaseSchema>;
export type StfReleaseRequest = z.infer<typeof stfReleaseRequestSchema>;
export type StfRemoteConnectRequest = z.infer<
  typeof stfRemoteConnectRequestSchema
>;
export type StfRemoteConnect = z.infer<typeof stfRemoteConnectSchema>;

export type { StfDevice };
