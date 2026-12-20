import { z } from "zod";

import { permissionCodeSchema } from "../permissions.js";

export const profileSchema = z
  .object({
    id: z.uuid(),
    username: z.string().min(1),
    email: z.email(),
    nickname: z.string().min(1).nullable(),
    status: z.enum(["active", "disabled", "locked", "deleted"]),
    roles: z.array(z.string().min(1)),
    permissions: z.array(permissionCodeSchema),
    authzVersion: z.number().int().nonnegative(),
  })
  .strict();

export type Profile = z.infer<typeof profileSchema>;
