import { z } from "zod";

import { permissionCodeSchema } from "../permissions.js";
import { profileSchema } from "./profile.js";
import { sessionSchema } from "./session.js";

export interface NavigationItem {
  id: string;
  type: "group" | "page" | "external";
  nameKey: string;
  path: string | null;
  icon: string | null;
  permissionCode: z.infer<typeof permissionCodeSchema> | null;
  activeMatch: string | null;
  children: NavigationItem[];
}

export const loginRequestSchema = z
  .object({
    account: z.string().trim().min(1).max(255),
    password: z.string().min(8).max(256),
  })
  .strict();

export const changePasswordRequestSchema = z
  .object({
    currentPassword: z.string().min(8).max(256),
    newPassword: z.string().min(8).max(256),
  })
  .strict()
  .refine((value) => value.currentPassword !== value.newPassword, {
    message: "新密码必须与当前密码不同",
    path: ["newPassword"],
  });

export const navigationItemSchema: z.ZodType<NavigationItem> = z.lazy(() =>
  z
    .object({
      id: z.uuid(),
      type: z.enum(["group", "page", "external"]),
      nameKey: z.string().min(1),
      path: z.string().min(1).nullable(),
      icon: z.string().min(1).nullable(),
      permissionCode: permissionCodeSchema.nullable(),
      activeMatch: z.string().min(1).nullable(),
      children: z.array(navigationItemSchema),
    })
    .strict(),
);

export const authContextSchema = z
  .object({
    profile: profileSchema,
    session: sessionSchema,
    csrfToken: z.string().min(43).max(128),
    navigation: z.array(navigationItemSchema),
    /**
     * Mobile token sessions only: scopes the account holds today that the
     * token was issued without (a 0.7 token predates scope v2). The App asks
     * the user to sign in again to get them; absent for browser sessions.
     */
    mobileScopesMissing: z.array(z.string()).optional(),
  })
  .strict();

export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
export type AuthContext = z.infer<typeof authContextSchema>;
