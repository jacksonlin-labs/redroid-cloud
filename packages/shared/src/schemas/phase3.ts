import { z } from "zod";

const utc = z.string().datetime({ offset: true });
export const groupClassSchema = z.enum([
  "once",
  "bookable",
  "hourly",
  "daily",
  "weekly",
  "monthly",
  "quaterly",
  "halfyearly",
  "yearly",
  "debug",
  "standard",
]);
export const freshnessSchema = z.enum(["fresh", "stale", "unknown"]);

const poolDeviceSchema = z
  .object({
    serial: z.string().min(1).nullable(),
    present: z.boolean().nullable(),
    ready: z.boolean().nullable(),
    using: z.boolean().nullable(),
    ownerLabel: z.string().nullable(),
    observedAt: utc.nullable(),
    freshness: freshnessSchema,
  })
  .strict();

export const poolInstanceSchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    androidRelease: z.string().min(1).nullable().default(null),
    apiLevel: z.number().int().positive().nullable().default(null),
    controller: z
      .object({
        desired: z.string().min(1),
        observed: z.string().min(1),
        health: z.string().min(1),
        publication: z.string().min(1),
        observedAt: utc,
      })
      .strict(),
    stf: poolDeviceSchema,
    /**
     * SR-T28: the same facts, named for after STF; `stf` stays for clients.
     * Optional so a new client still reads an API from before it (rolling
     * restart); the platform always sends it.
     */
    device: poolDeviceSchema.optional(),
    access: z
      .object({
        visible: z.boolean(),
        controllable: z.boolean(),
        reason: z.string().nullable(),
      })
      .strict(),
    groups: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
    bookings: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          startAt: utc.nullable(),
          stopAt: utc.nullable(),
        })
        .strict(),
    ),
    activeControlSessionId: z.string().nullable(),
  })
  .strict();

export const groupScheduleSchema = z
  .object({
    startAt: utc.nullable(),
    stopAt: utc.nullable(),
    repetitions: z.number().int().nonnegative(),
    displayTimeZone: z.string().min(1).max(64),
  })
  .strict();

export const groupWriteRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .regex(/^[0-9a-zA-Z-_./: ]{1,50}$/),
    class: groupClassSchema,
    state: z.enum(["pending", "ready"]),
    schedule: groupScheduleSchema,
    instanceIds: z.array(z.string().min(1)).max(500).default([]),
    memberUserIds: z.array(z.uuid()).max(500).default([]),
  })
  .strict()
  .superRefine((value, context) => {
    const { startAt, stopAt } = value.schedule;
    if ((startAt === null) !== (stopAt === null))
      context.addIssue({ code: "custom", message: "排期起止时间必须同时提供" });
    if (startAt && stopAt && Date.parse(startAt) >= Date.parse(stopAt))
      context.addIssue({
        code: "custom",
        message: "排期结束时间必须晚于开始时间",
      });
  });

export const groupSummarySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    class: groupClassSchema,
    state: z.enum(["pending", "ready", "unknown"]),
    active: z.boolean().nullable(),
    schedule: groupScheduleSchema,
    instanceIds: z.array(z.string().min(1)),
    memberUserIds: z.array(z.uuid()),
    technicalOwner: z.literal("platform-system-owner"),
    observedAt: utc,
    freshness: freshnessSchema,
    version: z.string().min(1),
  })
  .strict();

export const bookingSummarySchema = z
  .object({
    id: z.string().min(1),
    groupId: z.string().min(1),
    name: z.string().min(1),
    class: groupClassSchema,
    state: z.enum(["pending", "ready", "unknown"]),
    startAt: utc.nullable(),
    stopAt: utc.nullable(),
    repetitions: z.number().int().nonnegative(),
    instanceIds: z.array(z.string().min(1)),
    observedAt: utc,
    freshness: freshnessSchema,
  })
  .strict();

export const controlSessionStatusSchema = z.enum([
  "requested",
  "acquiring",
  "active",
  "reconnecting",
  "releasing",
  "released",
  "failed",
  "orphaned",
]);

export const createControlSessionRequestSchema = z
  .object({
    instanceId: z.string().min(1),
    mode: z.literal("control"),
    requestedCapabilities: z
      .array(
        z.enum([
          "screen",
          "input",
          "clipboard",
          "apps",
          "shell",
          "navigation",
          "remote-debug",
        ]),
      )
      .max(7),
    /** When an automation job holds the instance: wait it out, or abort it. */
    onAutomationJob: z.enum(["wait", "abort"]).optional(),
  })
  .strict();

export const controlSessionSchema = z
  .object({
    id: z.uuid(),
    userId: z.uuid(),
    instanceId: z.string().min(1),
    status: controlSessionStatusSchema,
    startedAt: utc.nullable(),
    lastHeartbeatAt: utc.nullable(),
    releasedAt: utc.nullable(),
    reason: z.string().nullable(),
    capabilities: z
      .object({
        control: z.literal("supported"),
        dataPlane: z.enum(["phase4-pending", "redroid-control-v1"]),
      })
      .strict(),
  })
  .strict();

export const controlTicketSchema = z
  .object({
    value: z.string().min(32),
    expiresAt: utc,
    dataPlane: z.literal("redroid-control-v1"),
    protocol: z.literal("redroid-control-v1"),
    websocketPath: z.string().startsWith("/ws/v1/control/"),
    capabilities: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const adbPublicKeyCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(128),
    publicKey: z.string().trim().min(32).max(16_384),
    expectedStfFingerprint: z
      .string()
      .regex(/^(?:[a-f0-9]{2}:){15}[a-f0-9]{2}$/i)
      .optional(),
  })
  .strict();

export const adbPublicKeySummarySchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    fingerprint: z.string(),
    syncStatus: z.enum(["pending", "synced", "delete_pending", "error"]),
    lastErrorCode: z.string().nullable(),
    createdAt: utc,
  })
  .strict();

export type PoolInstance = z.infer<typeof poolInstanceSchema>;
export type GroupWriteRequest = z.infer<typeof groupWriteRequestSchema>;
export type GroupSummary = z.infer<typeof groupSummarySchema>;
export type BookingSummary = z.infer<typeof bookingSummarySchema>;
export type ControlSession = z.infer<typeof controlSessionSchema>;
export type ControlTicket = z.infer<typeof controlTicketSchema>;
export type AdbPublicKeyCreate = z.infer<typeof adbPublicKeyCreateSchema>;
export type AdbPublicKeySummary = z.infer<typeof adbPublicKeySummarySchema>;
