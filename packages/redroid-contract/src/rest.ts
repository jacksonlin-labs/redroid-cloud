import { z } from "zod";

export const STF_CONTRACT_VERSION = "3.7.9" as const;

export const stfFreshnessSchema = z.enum(["fresh", "stale", "unknown"]);

export const stfDeviceSchema = z
  .object({
    serial: z.string().min(1),
    present: z.boolean(),
    ready: z.boolean(),
    using: z.boolean(),
    ownerRef: z.string().min(1).nullable(),
    /**
     * Whether STF currently has a remote ADB endpoint bound for this device,
     * and where. This is the only authoritative answer: the endpoint lives in
     * the device worker, so the platform cannot infer it from its own rows —
     * it survives page reloads, bridge restarts and console sessions alike.
     */
    remoteConnect: z.boolean().default(false),
    remoteConnectEndpoint: z.string().min(1).max(2048).nullable().default(null),
    observedAt: z.iso.datetime(),
    freshness: stfFreshnessSchema,
  })
  .strict();

export const stfApiErrorResponseSchema = z
  .object({
    success: z.literal(false),
    description: z.string().min(1),
  })
  .strict();

export const stfLiveDeviceObservationSchema = z
  .object({
    success: z.literal(true),
    device: z
      .object({
        serial: z.string().min(1),
        present: z.boolean(),
        ready: z.boolean(),
        using: z.boolean(),
        owner: z.string().min(1).nullable(),
        status: z.number().int(),
      })
      .strict(),
  })
  .strict();

export interface StfProbeContext {
  readonly requestId: string;
  readonly correlationId: string;
  readonly abortSignal?: AbortSignal;
}

export interface StfDeviceQuery {
  readonly scope?:
    "all" | "user" | "bookable" | "standard" | "origin" | "standardizable";
  readonly search?: string;
}

export interface StfDeviceAdapter {
  listDevices(
    query: StfDeviceQuery,
    context: StfProbeContext,
  ): Promise<readonly StfDevice[]>;
  getDevice(serial: string, context: StfProbeContext): Promise<StfDevice>;
}

export type StfDevice = z.infer<typeof stfDeviceSchema>;
export type StfApiErrorResponse = z.infer<typeof stfApiErrorResponseSchema>;
export type StfLiveDeviceObservation = z.infer<
  typeof stfLiveDeviceObservationSchema
>;
