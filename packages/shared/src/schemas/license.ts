import { z } from "zod";

export const LICENSE_FEATURES = [
  "mobile",
  "mobile.tools",
  "automation",
  "agent",
  "security",
  "branding",
] as const;
export const licenseFeatureSchema = z.enum(LICENSE_FEATURES);

export const LICENSE_EDITIONS = ["standard", "professional", "enterprise"] as const;

export const licensePayloadSchema = z
  .object({
    schema: z.literal(1),
    licenseId: z.string().uuid(),
    deploymentId: z.string().uuid(),
    customer: z.string().trim().min(1).max(128),
    edition: z.enum(LICENSE_EDITIONS),
    features: z.array(licenseFeatureSchema).min(1),
    maxInstances: z.number().int().min(1).max(100000),
    maxMobileDevices: z.number().int().min(0).max(100000),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime().nullable(),
    supportUntil: z.string().datetime(),
  })
  .strict();

export const licenseFileSchema = z
  .object({ payload: licensePayloadSchema, signature: z.string().min(80).max(100) })
  .strict();

export const LICENSE_STATES = ["unlicensed", "invalid", "valid", "expiring", "grace", "expired"] as const;
export const licenseStateSchema = z.enum(LICENSE_STATES);

export const UNLICENSED_LIMITS = { maxInstances: 5, maxMobileDevices: 3 } as const;
export const LICENSE_EXPIRING_DAYS = 30;
export const LICENSE_GRACE_DAYS = 7;

export const licenseStatusSchema = z
  .object({
    state: licenseStateSchema,
    deploymentId: z.string().uuid(),
    license: licensePayloadSchema.nullable(),
    usage: z.object({ instances: z.number().int(), mobileDevices: z.number().int() }).strict(),
    effectiveLimits: z.object({ maxInstances: z.number().int(), maxMobileDevices: z.number().int() }).strict(),
    effectiveFeatures: z.array(licenseFeatureSchema),
  })
  .strict();

/** Features exposed while the deployment is unlicensed or the file is invalid. */
export const UNLICENSED_EFFECTIVE_FEATURES = [
  "mobile",
  "mobile.tools",
  "automation",
  "agent",
  "security",
] as const;

export type LicenseFeature = z.infer<typeof licenseFeatureSchema>;
export type LicensePayload = z.infer<typeof licensePayloadSchema>;
export type LicenseFile = z.infer<typeof licenseFileSchema>;
export type LicenseState = z.infer<typeof licenseStateSchema>;
export type LicenseStatus = z.infer<typeof licenseStatusSchema>;
