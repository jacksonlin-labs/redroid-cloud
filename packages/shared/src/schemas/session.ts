import { z } from "zod";

export const sessionStateSchema = z.enum([
  "active",
  "idle_expired",
  "absolute_expired",
  "revoked",
  "step_up_required",
]);

export const sessionSchema = z
  .object({
    id: z.uuid(),
    state: sessionStateSchema,
    createdAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime(),
    idleExpiresAt: z.iso.datetime(),
    absoluteExpiresAt: z.iso.datetime(),
    authzVersion: z.number().int().positive(),
    recentAuthenticationAt: z.iso.datetime(),
    passwordChangeRequired: z.boolean(),
  })
  .strict();

export type SessionState = z.infer<typeof sessionStateSchema>;
export type Session = z.infer<typeof sessionSchema>;
