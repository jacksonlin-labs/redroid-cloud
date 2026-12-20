import { z } from "zod";

import { permissionCodeSchema } from "../permissions.js";

export const userStatusSchema = z.enum([
  "active",
  "disabled",
  "locked",
  "deleted",
]);

export const userSummarySchema = z
  .object({
    id: z.uuid(),
    username: z.string().min(1),
    email: z.email(),
    nickname: z.string().min(1).nullable(),
    status: userStatusSchema,
    authzVersion: z.number().int().positive(),
    passwordChangeRequired: z.boolean(),
    roles: z.array(z.string().min(1)),
  })
  .strict();

export const createUserRequestSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z0-9._-]+$/, "账号只能包含字母、数字、点、下划线和连字符"),
    email: z.email().max(255),
    nickname: z.string().trim().min(1).max(64).nullable().optional(),
    password: z.string().min(8).max(256),
    roleIds: z.array(z.uuid()).max(64).default([]),
  })
  .strict();

export const disableUserRequestSchema = z
  .object({ reason: z.string().trim().min(3).max(255) })
  .strict();

export const enableUserRequestSchema = disableUserRequestSchema;
export const deleteUserRequestSchema = disableUserRequestSchema;
export const assignUserRolesRequestSchema = z
  .object({
    roleIds: z.array(z.uuid()).max(64),
  })
  .strict();

export const resetPasswordRequestSchema = z
  .object({ reason: z.string().trim().min(3).max(255) })
  .strict();

export const temporaryCredentialSchema = z
  .object({
    temporaryPassword: z.string().min(8).max(256),
    passwordChangeRequired: z.literal(true),
  })
  .strict();

export const roleStatusSchema = z.enum(["active", "disabled"]);

export const permissionSummarySchema = z
  .object({
    id: z.uuid(),
    code: permissionCodeSchema,
    name: z.string().min(1).max(128),
    description: z.string().nullable(),
    protected: z.boolean(),
  })
  .strict();

export const createPermissionRequestSchema = z
  .object({
    code: permissionCodeSchema,
    name: z.string().trim().min(1).max(128),
    description: z.string().trim().max(1000).nullable().default(null),
  })
  .strict();

export const roleSummarySchema = z
  .object({
    id: z.uuid(),
    code: z.string().min(1).max(64),
    name: z.string().min(1).max(128),
    description: z.string().nullable(),
    status: roleStatusSchema,
    protected: z.boolean(),
    permissionCodes: z.array(permissionCodeSchema),
  })
  .strict();

export const createRoleRequestSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z][a-z0-9_:-]*$/, "角色编码必须以小写字母开头"),
    name: z.string().trim().min(1).max(128),
    description: z.string().trim().max(1000).nullable().optional(),
    permissionCodes: z.array(permissionCodeSchema).default([]),
  })
  .strict();

export const updateRoleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(128).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    status: roleStatusSchema.optional(),
    permissionCodes: z.array(permissionCodeSchema).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "至少提供一个变更字段");

export const menuTypeSchema = z.enum(["group", "page", "external"]);

export const menuSummarySchema = z
  .object({
    id: z.uuid(),
    parentId: z.uuid().nullable(),
    type: menuTypeSchema,
    nameKey: z.string().min(1).max(128),
    path: z.string().min(1).max(255).nullable(),
    permissionCode: permissionCodeSchema.nullable(),
    sort: z.number().int(),
    visible: z.boolean(),
  })
  .strict();

const createMenuCommonShape = {
  parentId: z.uuid().nullable().default(null),
  nameKey: z.string().trim().min(1).max(128),
  permissionCode: permissionCodeSchema.nullable().default(null),
  sort: z.number().int().min(-10000).max(10000).default(0),
  visible: z.boolean().default(true),
};

export const createMenuRequestSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...createMenuCommonShape,
      type: z.literal("group"),
      path: z.null().default(null),
    })
    .strict(),
  z
    .object({
      ...createMenuCommonShape,
      type: z.literal("page"),
      path: z.string().trim().min(1).max(255),
    })
    .strict(),
  z
    .object({
      ...createMenuCommonShape,
      type: z.literal("external"),
      path: z.string().trim().min(1).max(255),
    })
    .strict(),
]);

export const updateMenuRequestSchema = z
  .object({
    parentId: z.uuid().nullable().optional(),
    type: menuTypeSchema.optional(),
    nameKey: z.string().trim().min(1).max(128).optional(),
    path: z.string().trim().min(1).max(255).nullable().optional(),
    permissionCode: permissionCodeSchema.nullable().optional(),
    sort: z.number().int().min(-10000).max(10000).optional(),
    visible: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "至少提供一个变更字段");

export const auditEventSummarySchema = z
  .object({
    id: z.uuid(),
    occurredAt: z.iso.datetime(),
    actorLabel: z.string(),
    source: z.string(),
    action: z.string(),
    targetType: z.string(),
    targetId: z.string(),
    result: z.string(),
    correlationId: z.string(),
    metadata: z.record(z.string(), z.unknown()),
  })
  .strict();

export const loginEventSummarySchema = z
  .object({
    id: z.number().int().positive(),
    occurredAt: z.iso.datetime(),
    userLabel: z.string().nullable(),
    result: z.string(),
    errorCode: z.string().nullable(),
    requestId: z.string(),
    correlationId: z.string(),
    userAgentSummary: z.string().nullable(),
  })
  .strict();

export type UserSummary = z.infer<typeof userSummarySchema>;
export type PermissionSummary = z.infer<typeof permissionSummarySchema>;
export type CreatePermissionRequest = z.infer<
  typeof createPermissionRequestSchema
>;
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;
export type DisableUserRequest = z.infer<typeof disableUserRequestSchema>;
export type EnableUserRequest = z.infer<typeof enableUserRequestSchema>;
export type DeleteUserRequest = z.infer<typeof deleteUserRequestSchema>;
export type AssignUserRolesRequest = z.infer<
  typeof assignUserRolesRequestSchema
>;
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>;
export type TemporaryCredential = z.infer<typeof temporaryCredentialSchema>;
export type RoleSummary = z.infer<typeof roleSummarySchema>;
export type CreateRoleRequest = z.infer<typeof createRoleRequestSchema>;
export type UpdateRoleRequest = z.infer<typeof updateRoleRequestSchema>;
export type MenuSummary = z.infer<typeof menuSummarySchema>;
export type CreateMenuRequest = z.infer<typeof createMenuRequestSchema>;
export type UpdateMenuRequest = z.infer<typeof updateMenuRequestSchema>;
export type AuditEventSummary = z.infer<typeof auditEventSummarySchema>;
export type LoginEventSummary = z.infer<typeof loginEventSummarySchema>;
