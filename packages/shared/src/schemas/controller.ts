import { z } from "zod";

const date = z.string().datetime({ offset: true });
export const controllerInstanceSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  logicalSerial: z.string(),
  desiredState: z.string(),
  observedState: z.string(),
  healthState: z.string(),
  publicationState: z.string(),
  publish: z.boolean(),
  imageId: z.string().optional(),
  androidRelease: z.string().optional(),
  apiLevel: z.number().int().optional(),
  resourceProfileId: z.string().optional(),
  proxyProfileId: z.string().optional(),
  cpuMillicores: z.number().int().optional(),
  memoryBytes: z.number().int().optional(),
  pidsLimit: z.number().int().optional(),
  diskBytes: z.number().int().optional(),
  inodeLimit: z.number().int().optional(),
  adbPort: z.number().int(),
  dataPath: z.string(),
  projectId: z.number().int(),
  leaseStatus: z.string().optional(),
  leaseExpiresAt: date.optional(),
  leaseMaxAt: date.optional(),
  updatedAt: date,
  integration: z.object({
    stf: z.literal("unavailable"),
    observedAt: date,
    source: z.literal("controller"),
  }),
});
export const controllerOperationSchema = z.object({
  id: z.string(),
  instanceId: z.string(),
  type: z.string(),
  status: z.string(),
  currentStep: z.string(),
  stepIndex: z.number().int(),
  attempt: z.number().int(),
  maxAttempts: z.number().int(),
  lastErrorCode: z.string().optional(),
  lastErrorDetail: z.string().optional(),
  createdAt: date,
  updatedAt: date,
});
export const controllerOperationTicketSchema = z.object({
  operationId: z.string(),
  instanceId: z.string(),
  type: z.enum([
    "create",
    "start",
    "stop",
    "reset",
    "rebuild",
    "delete",
    "reclaim",
  ]),
  status: z.enum([
    "queued",
    "running",
    "retry",
    "succeeded",
    "failed",
    "canceled",
  ]),
});
export const controllerProvisionResultSchema = z.object({
  instanceId: z.string(),
  operationId: z.string(),
  displayName: z.string(),
  logicalSerial: z.string(),
  adbPort: z.number().int(),
  projectId: z.number().int(),
  dataPath: z.string(),
  leaseExpiresAt: date.optional(),
  leaseMaxAt: date.optional(),
});
export const controllerPaginationSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
});
const capacity = z.object({
  used: z.number(),
  total: z.number(),
  reserved: z.number(),
  usable: z.number(),
  available: z.number(),
});
export const controllerDashboardSchema = z.object({
  generatedAt: date,
  observationOnly: z.boolean(),
  version: z.string().optional(),
  services: z.record(
    z.string(),
    z.object({ status: z.string(), detail: z.string().optional() }),
  ),
  capacity: z.record(z.string(), capacity),
  pools: z.record(z.string(), capacity),
  instances: z.record(z.string(), z.number()),
  operations: z.record(z.string(), z.number()),
  exceptions: z.object({
    findings: z.number(),
    failedOperations: z.number(),
    failedQuarantines: z.number(),
  }),
});
export const controllerCatalogSchema = z.object({
  images: z.array(
    z
      .object({
        id: z.string(),
        androidRelease: z.string(),
        apiLevel: z.number(),
        imageDigest: z.string(),
        architecture: z.string(),
        minimumKernel: z.string().optional(),
        status: z.string(),
        instanceCount: z.number().int().nonnegative().optional(),
      })
      .strict(),
  ),
  resourceProfiles: z.array(
    z
      .object({
        id: z.string(),
        cpuMillicores: z.number().int().min(1000).multipleOf(1000),
        memoryBytes: z.number(),
        memorySwapBytes: z.number(),
        pidsLimit: z.number(),
        diskBytes: z.number(),
        inodeLimit: z.number(),
        bootProfile: z.object({
          width: z.number().int().positive(),
          height: z.number().int().positive(),
          dpi: z.number().int().positive(),
          fps: z.number().int().positive(),
          gpuMode: z.enum(["guest", "host"]),
        }),
        status: z.string(),
      })
      .strict(),
  ),
  proxyProfiles: z.array(
    z
      .object({
        id: z.string(),
        mode: z.string(),
        config: z.object({
          host: z.string().optional(),
          port: z.number().int().optional(),
          bypassHosts: z.array(z.string()).optional(),
        }),
        status: z.string(),
      })
      .strict(),
  ),
});
export const controllerImageCandidateSchema = z.object({
  reference: z.string(),
  digest: z.string(),
  repository: z.string(),
  tag: z.string(),
  architecture: z.string(),
  os: z.string(),
  sizeBytes: z.number().int(),
  createdAt: date.optional(),
  inferredAndroidRelease: z.string().optional(),
  inferredApiLevel: z.number().int().optional(),
  alreadyCataloged: z.boolean().optional(),
  importable: z.boolean().optional(),
});
export const controllerRedroidImageSchema = z.object({
  reference: z.string(),
  digest: z.string(),
  repository: z.string(),
  tag: z.string(),
  architecture: z.string(),
  os: z.string(),
  sizeBytes: z.number().int(),
  lastUpdatedAt: date,
  inferredAndroidRelease: z.string(),
  inferredApiLevel: z.number().int(),
  downloadStatus: z.enum(["not_downloaded", "pulling", "downloaded", "failed"]),
  alreadyCataloged: z.boolean(),
  importable: z.boolean(),
  downloadedBytes: z.number().int().optional(),
  totalBytes: z.number().int().optional(),
  downloadSpeedBytesPerSecond: z.number().int().optional(),
  lastError: z.string().optional(),
});
export const controllerImagePullSchema = z.object({
  reference: z.string(),
  status: z.enum(["pulling", "downloaded", "failed", "canceled"]),
  updatedAt: date.optional(),
});
export const controllerQuarantineSchema = z.object({
  id: z.string(),
  operationId: z.string(),
  instanceId: z.string(),
  quarantinePath: z.string(),
  projectId: z.number(),
  status: z.string(),
  retentionUntil: date,
  cleanupAttempt: z.number(),
  cleanupMaxAttempts: z.number(),
  lastError: z.string().optional(),
});
export const controllerAuditSchema = z.object({
  id: z.number(),
  actor: z.string(),
  source: z.string(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  result: z.string(),
  event: z.record(z.string(), z.unknown()),
  createdAt: date,
});
export type ControllerInstanceView = z.infer<typeof controllerInstanceSchema>;
export type ControllerOperationView = z.infer<typeof controllerOperationSchema>;
export type ControllerOperationTicket = z.infer<
  typeof controllerOperationTicketSchema
>;
export type ControllerProvisionResult = z.infer<
  typeof controllerProvisionResultSchema
>;
export type ControllerDashboardView = z.infer<typeof controllerDashboardSchema>;
export type ControllerCatalogView = z.infer<typeof controllerCatalogSchema>;
export type ControllerQuarantineView = z.infer<
  typeof controllerQuarantineSchema
>;
export type ControllerAuditView = z.infer<typeof controllerAuditSchema>;
