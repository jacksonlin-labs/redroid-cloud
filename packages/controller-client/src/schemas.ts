import { z } from "zod";

export const identifierSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const dateTimeSchema = z.iso.datetime({ offset: true });

export const redactControllerDetail = (value: string): string =>
  /(?:password|token|secret|authorization|cookie|\/var\/|\/srv\/|stack|panic)/i.test(
    value,
  )
    ? "Controller 操作失败，详细信息已脱敏"
    : value.slice(0, 500);

export const serviceHealthSchema = z.object({
  status: z.enum(["healthy", "degraded", "unavailable", "disabled", "unknown"]),
  detail: z.string().optional(),
});
export const capacityValueSchema = z.object({
  used: z.number().int(),
  total: z.number().int(),
  reserved: z.number().int(),
  usable: z.number().int(),
  available: z.number().int(),
});
export const dashboardSchema = z.object({
  generatedAt: dateTimeSchema,
  observationOnly: z.boolean(),
  version: z.string().optional(),
  services: z.record(z.string(), serviceHealthSchema),
  capacity: z.record(z.string(), capacityValueSchema),
  pools: z.record(z.string(), capacityValueSchema),
  instances: z.record(z.string(), z.number().int()),
  operations: z.record(z.string(), z.number().int()),
  exceptions: z.object({
    findings: z.number().int(),
    failedOperations: z.number().int(),
    failedQuarantines: z.number().int(),
  }),
});

export const bootProfileSchema = z.object({
  width: z.number().int(),
  height: z.number().int(),
  dpi: z.number().int(),
  fps: z.number().int(),
  gpuMode: z.enum(["guest", "host"]),
});

/**
 * Derived once per instance and stable for its whole life. The seed is absent
 * on purpose: it is the only value here that is not reproducible from the
 * others, and nothing outside the Controller needs it.
 */
export const deviceIdentitySchema = z.object({
  serial: z.string(),
  wifiMac: z.string(),
  bluetoothMac: z.string(),
  androidId: z.string(),
  advertisingId: z.string(),
});

export const instanceSchema = z.object({
  id: identifierSchema,
  displayName: z.string().min(1).max(80),
  logicalSerial: z.string(),
  desiredState: z.string(),
  observedState: z.string(),
  healthState: z.string(),
  publicationState: z.enum(["unpublished", "publishing", "published"]),
  publish: z.boolean(),
  imageId: identifierSchema.optional(),
  androidRelease: z.string().optional(),
  apiLevel: z.number().int().optional(),
  resourceProfileId: identifierSchema.optional(),
  proxyProfileId: identifierSchema.optional(),
  deviceProfileId: identifierSchema.optional(),
  deviceIdentity: deviceIdentitySchema.optional(),
  cpuMillicores: z.number().int().optional(),
  memoryBytes: z.number().int().optional(),
  memorySwapBytes: z.number().int().optional(),
  pidsLimit: z.number().int().optional(),
  diskBytes: z.number().int().optional(),
  inodeLimit: z.number().int().optional(),
  bootProfile: bootProfileSchema.optional(),
  hardwareCustomized: z.boolean().optional(),
  configuredAt: dateTimeSchema.optional(),
  adbPort: z.number().int(),
  dataPath: z.string(),
  projectId: z.number().int(),
  leaseStatus: z
    .enum(["active", "grace", "reclaiming", "reclaimed"])
    .optional(),
  leaseExpiresAt: dateTimeSchema.optional(),
  leaseMaxAt: dateTimeSchema.optional(),
  updatedAt: dateTimeSchema,
});

export const operationStatusSchema = z.enum([
  "queued",
  "running",
  "retry",
  "succeeded",
  "failed",
  "canceled",
]);
export const operationTypeSchema = z.enum([
  "create",
  "start",
  "stop",
  "reset",
  "rebuild",
  "reconfigure",
  "delete",
  "reclaim",
]);
export const operationSchema = z.object({
  id: identifierSchema,
  instanceId: identifierSchema,
  type: z.string(),
  status: operationStatusSchema,
  currentStep: z.string(),
  stepIndex: z.number().int(),
  attempt: z.number().int(),
  maxAttempts: z.number().int(),
  lastErrorCode: z.string().optional(),
  lastErrorDetail: z.string().transform(redactControllerDetail).optional(),
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
});
export const operationPageSchema = z.object({
  operations: z.array(operationSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});

export const imageSchema = z.object({
  id: identifierSchema,
  name: z.string().min(1).max(80),
  androidRelease: z.string(),
  apiLevel: z.number().int(),
  imageDigest: z.string(),
  architecture: z.enum(["amd64", "arm64"]),
  minimumKernel: z.string().optional(),
  /**
   * Whether the image carries the identity layer. Not inferable from a digest,
   * so an operator states it; a profile the command line cannot express is
   * refused on an image without it.
   */
  hasIdentityLayer: z.boolean().optional().default(false),
  status: z.enum(["testing", "approved", "deprecated", "blocked"]),
  instanceCount: z.number().int().nonnegative().optional(),
});
export const resourceProfileSchema = z.object({
  id: identifierSchema,
  name: z.string().min(1).max(80),
  cpuMillicores: z.number().int().min(1000).multipleOf(1000),
  memoryBytes: z.number().int(),
  memorySwapBytes: z.number().int(),
  pidsLimit: z.number().int(),
  diskBytes: z.number().int(),
  inodeLimit: z.number().int(),
  bootProfile: bootProfileSchema,
  status: z.enum(["approved", "deprecated", "blocked"]),
});
export const proxyProfileSchema = z.object({
  id: identifierSchema,
  /**
   * Display name. Unlike the id - which instances reference and which therefore
   * cannot move - this is free to change when an upstream is replaced.
   */
  name: z.string().max(80).optional(),
  mode: z.enum(["none", "http", "socks5"]),
  config: z.object({
    host: z.string().optional(),
    port: z.number().int().optional(),
    bypassHosts: z.array(z.string()).optional(),
  }),
  status: z.enum(["enabled", "disabled"]),
});
/**
 * Printable ASCII, no leading or trailing space. An interior space is allowed
 * but cannot ride the container command line - reDroid truncates there and no
 * escape works - so a profile using one requires an image with the identity
 * layer. Excluding non-ASCII rejects U+00A0, which does survive the parser and
 * renders like a space but fails any equality check against the value it
 * imitates - worse than not spoofing.
 */
export const devicePropValueSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/);
export const deviceProfileSpecSchema = z.object({
  brand: devicePropValueSchema,
  manufacturer: devicePropValueSchema,
  model: devicePropValueSchema,
  device: devicePropValueSchema,
  productName: devicePropValueSchema,
  androidRelease: z.string().regex(/^[0-9]+(\.[0-9]+){0,2}$/),
  buildId: devicePropValueSchema,
  incremental: devicePropValueSchema,
  securityPatch: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
  socManufacturer: devicePropValueSchema.optional(),
  socModel: devicePropValueSchema.optional(),
  board: devicePropValueSchema.optional(),
  platform: devicePropValueSchema.optional(),
  hardware: devicePropValueSchema.optional(),
  serialCharset: z.enum(["hex-upper", "alnum-upper", "digits"]),
  serialLength: z.number().int().min(6).max(24),
  macPrefix: z
    .string()
    .regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){2}$/)
    .optional(),
});
export const deviceProfileSchema = z.object({
  id: identifierSchema,
  name: z.string().min(1).max(80),
  spec: deviceProfileSpecSchema,
  status: z.enum(["approved", "deprecated", "blocked"]),
});
export const catalogSchema = z.object({
  images: z.array(imageSchema),
  resourceProfiles: z.array(resourceProfileSchema),
  proxyProfiles: z.array(proxyProfileSchema),
  deviceProfiles: z.array(deviceProfileSchema),
});

export const imageCandidateSchema = z.object({
  reference: z.string(),
  digest: z.string(),
  repository: z.string(),
  tag: z.string(),
  architecture: z.string(),
  os: z.string(),
  sizeBytes: z.number().int(),
  createdAt: dateTimeSchema.optional(),
  inferredAndroidRelease: z.string().optional(),
  inferredApiLevel: z.number().int().optional(),
  alreadyCataloged: z.boolean().optional(),
  importable: z.boolean().optional(),
});
export const redroidImageSchema = z.object({
  reference: z.string(),
  digest: z.string(),
  repository: z.string(),
  tag: z.string(),
  architecture: z.string(),
  os: z.string(),
  sizeBytes: z.number().int(),
  lastUpdatedAt: dateTimeSchema,
  inferredAndroidRelease: z.string(),
  inferredApiLevel: z.number().int(),
  downloadStatus: z.enum(["not_downloaded", "pulling", "downloaded", "failed"]),
  alreadyCataloged: z.boolean(),
  importable: z.boolean(),
  downloadedBytes: z.number().int().optional(),
  totalBytes: z.number().int().optional(),
  downloadSpeedBytesPerSecond: z.number().int().optional(),
  lastError: z.string().transform(redactControllerDetail).optional(),
});
export const imagePullSchema = z.object({
  reference: z.string(),
  status: z.enum(["pulling", "downloaded", "failed", "canceled"]),
  updatedAt: dateTimeSchema.optional(),
});

/**
 * The result of probing one network profile's upstream. `failure` is a closed
 * set so the console can map it to copy; a probe that ran and found nothing is
 * still a successful call, with `reachable: false`.
 */
export const proxyCheckSchema = z.object({
  reachable: z.boolean(),
  latencyMs: z.number().int(),
  target: z.string(),
  failure: z
    .enum([
      "INVALID_REQUEST",
      "PROXY_UNREACHABLE",
      "PROXY_REJECTED",
      "TARGET_UNREACHABLE",
      "HANDSHAKE_FAILED",
      "TIMED_OUT",
    ])
    .optional(),
  detail: z.string().optional(),
  egress: z
    .object({
      ip: z.string(),
      hostname: z.string().optional(),
      city: z.string().optional(),
      region: z.string().optional(),
      country: z.string().optional(),
      loc: z.string().optional(),
      org: z.string().optional(),
      postal: z.string().optional(),
      timezone: z.string().optional(),
    })
    .optional(),
  egressDetail: z.string().optional(),
  checkedAt: dateTimeSchema,
});

/**
 * One image a build left on the host. Builds do not publish: an operator
 * imports the image, which gives it a catalog id of its own.
 */
export const imageBuildProductSchema = z.object({
  tag: z.string(),
  digest: z.string(),
  hasGms: z.boolean(),
  /** Which MindTheGapps release went in, and whether it targets this Android. */
  gappsVersion: z.string().optional(),
  gappsMatched: z.boolean().optional(),
  /** The payload is arm64 on an x86_64 image, run through its NDK translation. */
  gappsTranslated: z.boolean().optional(),
});

/**
 * What MindTheGapps publishes for one architecture. `pinned` false means the
 * Controller knows of the release but has no checksum for it, and will refuse
 * to build with it rather than trust whatever the download returns.
 */
export const gmsPayloadSchema = z.object({
  androidRelease: z.string(),
  version: z.string(),
  pinned: z.boolean(),
});

/**
 * What a GMS build from one base would use. `translation` is only reported for
 * x86_64 bases, and comes from the library file itself, never from properties.
 */
export const gmsPayloadResolutionSchema = z.object({
  base: z.string(),
  architecture: z.enum(["x86_64", "arm64-v8a"]),
  androidRelease: z.string(),
  translation: z.boolean().optional(),
  kind: z.enum(["match", "translated", "substitute", "unpinned", "none"]),
  version: z.string().optional(),
  payloadArchitecture: z.enum(["x86_64", "arm64-v8a"]).optional(),
});

export const gmsPayloadMatrixSchema = z.object({
  architectures: z.record(z.string(), z.array(gmsPayloadSchema)),
  newest: z.record(z.string(), z.string()),
  resolution: gmsPayloadResolutionSchema.optional(),
});

export const imageBuildSchema = z.object({
  tag: z.string(),
  base: z.string(),
  version: z.string(),
  revision: z.number().int(),
  withGms: z.boolean(),
  status: z.enum(["running", "succeeded", "failed", "canceled"]),
  phase: z
    .enum(["fetch_magisk", "build_identity", "fetch_gapps", "build_gms"])
    .optional(),
  detail: z.string().optional(),
  startedAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
  lastError: z.string().optional(),
  artifacts: z.array(imageBuildProductSchema).optional(),
});

export const quarantineSchema = z.object({
  id: identifierSchema,
  operationId: identifierSchema,
  instanceId: identifierSchema,
  quarantinePath: z.string(),
  projectId: z.number().int(),
  status: z.enum(["reserved", "moved", "cleaning", "cleaned", "failed"]),
  retentionUntil: dateTimeSchema,
  cleanupAttempt: z.number().int(),
  cleanupMaxAttempts: z.number().int(),
  lastError: z.string().transform(redactControllerDetail).optional(),
});
export const auditEventSchema = z.object({
  id: z.number().int(),
  actor: z.string(),
  source: z.string(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  result: z.string(),
  event: z.record(z.string(), z.unknown()),
  createdAt: dateTimeSchema,
});
export const inventorySchema = z.object({
  runId: z.number().int(),
  generatedAt: dateTimeSchema,
  reconciledAt: dateTimeSchema,
  dockerVersion: z.string(),
  dockerApi: z.string(),
  counts: z.record(z.string(), z.unknown()),
  containers: z.array(z.record(z.string(), z.unknown())),
  findings: z.array(z.record(z.string(), z.unknown())),
});
export const healthSchema = z.object({
  status: z.string(),
  observationOnly: z.boolean().optional(),
});

export const operationTicketSchema = z.object({
  operationId: identifierSchema,
  instanceId: identifierSchema,
  type: operationTypeSchema,
  status: operationStatusSchema,
});
export const instanceHardwareSchema = z.object({
  cpuMillicores: z.number().int(),
  memoryBytes: z.number().int(),
  memorySwapBytes: z.number().int(),
  pidsLimit: z.number().int(),
  diskBytes: z.number().int(),
  inodeLimit: z.number().int(),
  bootProfile: bootProfileSchema,
});
export const instanceConfigurationSchema = z.object({
  hardware: instanceHardwareSchema,
  proxyProfileId: z.string(),
  publish: z.boolean(),
});
export const configurationChangeSchema = z.object({
  runtime: z.boolean(),
  quota: z.boolean(),
  publication: z.boolean(),
});
export const reconfigureResultSchema = z.object({
  instanceId: identifierSchema,
  configuration: instanceConfigurationSchema,
  change: configurationChangeSchema,
  operation: operationTicketSchema.optional(),
});
export const instanceConfigurationPatchSchema = z
  .object({
    resetToProfile: z.boolean(),
    cpuMillicores: z.number().int().min(1000).multipleOf(1000),
    memoryBytes: z.number().int().positive(),
    memorySwapBytes: z.number().int().positive(),
    pidsLimit: z.number().int().positive(),
    diskBytes: z.number().int().positive(),
    inodeLimit: z.number().int().positive(),
    bootProfile: bootProfileSchema,
    proxyProfileId: z.union([identifierSchema, z.literal("")]),
    publish: z.boolean(),
  })
  .partial()
  .strict();
export const provisionResultSchema = z.object({
  instanceId: identifierSchema,
  operationId: identifierSchema,
  displayName: z.string(),
  logicalSerial: z.string(),
  adbPort: z.number().int(),
  projectId: z.number().int(),
  dataPath: z.string(),
  leaseExpiresAt: dateTimeSchema.optional(),
  leaseMaxAt: dateTimeSchema.optional(),
});

export type Dashboard = z.infer<typeof dashboardSchema>;
export type Instance = z.infer<typeof instanceSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type OperationStatus = z.infer<typeof operationStatusSchema>;
export type OperationType = z.infer<typeof operationTypeSchema>;
export type OperationPage = z.infer<typeof operationPageSchema>;
export type Catalog = z.infer<typeof catalogSchema>;
export type InstanceHardware = z.infer<typeof instanceHardwareSchema>;
export type InstanceConfiguration = z.infer<typeof instanceConfigurationSchema>;
export type ConfigurationChange = z.infer<typeof configurationChangeSchema>;
export type ReconfigureResult = z.infer<typeof reconfigureResultSchema>;
export type InstanceConfigurationPatch = z.infer<
  typeof instanceConfigurationPatchSchema
>;
export type ImageCandidate = z.infer<typeof imageCandidateSchema>;
export type RedroidImage = z.infer<typeof redroidImageSchema>;
export type ImagePull = z.infer<typeof imagePullSchema>;
export type ProxyCheck = z.infer<typeof proxyCheckSchema>;
export type ImageBuild = z.infer<typeof imageBuildSchema>;
export type GmsPayloadMatrix = z.infer<typeof gmsPayloadMatrixSchema>;
export type GmsPayloadResolution = z.infer<typeof gmsPayloadResolutionSchema>;
export type Quarantine = z.infer<typeof quarantineSchema>;
export type QuarantineStatus = Quarantine["status"];
export type AuditEvent = z.infer<typeof auditEventSchema>;
export type Inventory = z.infer<typeof inventorySchema>;
export type Health = z.infer<typeof healthSchema>;
export type OperationTicket = z.infer<typeof operationTicketSchema>;
export type ProvisionResult = z.infer<typeof provisionResultSchema>;
