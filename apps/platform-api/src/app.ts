import { Readable } from "node:stream";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  PERMISSIONS,
  apiErrorSchema,
  apiSuccessSchema,
  auditEventSummarySchema,
  authContextSchema,
  assignUserRolesRequestSchema,
  changePasswordRequestSchema,
  createMenuRequestSchema,
  createPermissionRequestSchema,
  createRoleRequestSchema,
  createUserRequestSchema,
  disableUserRequestSchema,
  deleteUserRequestSchema,
  errorCodeSchema,
  enableUserRequestSchema,
  loginRequestSchema,
  loginEventSummarySchema,
  menuSummarySchema,
  permissionCodeSchema,
  permissionSummarySchema,
  profileSchema,
  resetPasswordRequestSchema,
  roleSummarySchema,
  temporaryCredentialSchema,
  updateMenuRequestSchema,
  updateRoleRequestSchema,
  userSummarySchema,
  adbPublicKeyCreateSchema,
  adbPublicKeySummarySchema,
  bookingSummarySchema,
  controlSessionSchema,
  controlTicketSchema,
  createControlSessionRequestSchema,
  groupSummarySchema,
  groupWriteRequestSchema,
  issueControlTicketRequestSchema,
  poolInstanceSchema,
  workspaceSessionSchema,
  remoteAdbEndpointSchema,
  systemSettingsSchema,
  systemSettingsUpdateSchema,
  remoteAdbListSchema,
  remoteAdbPermanentSchema,
  remoteAdbStateSchema,
  apiTokenSessionSchema,
  type ApiError,
  apiTokenCreateSchema,
  apiTokenCreatedSchema,
  apiTokenSummarySchema,
  preferenceSchema,
  announcementSchema,
  createAutomationJobRequestSchema,
  automationDryRunRequestSchema,
  automationDryRunResultSchema,
  automationJobViewSchema,
  automationJobSummarySchema,
  createAutomationScriptRequestSchema,
  createAutomationScriptVersionRequestSchema,
  publishAutomationScriptRequestSchema,
  runAutomationScriptRequestSchema,
  automationScriptViewSchema,
  automationScriptSummarySchema,
  automationArtifactSchema,
  createAutomationScheduleRequestSchema,
  automationScheduleSchema,
  automationInstanceReadyRunSchema,
  createAgentModelConfigRequestSchema,
  updateAgentModelConfigRequestSchema,
  agentModelChoiceSchema,
  agentModelConfigSchema,
  createAgentRunRequestSchema,
  agentRunViewSchema,
  agentRunSummarySchema,
  materializeAgentRunResultSchema,
  automationContentKindSchema,
  automationContentSchema,
  automationWebhookSchema,
  automationWebhookCreatedSchema,
  createAutomationWebhookRequestSchema,
  mobileLogoutRequestSchema,
} from "@redroid/shared";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import {
  phase4CapabilitySchema,
  phase4TicketGrantSchema,
} from "@redroid/redroid-contract";
import {
  ControllerClientError,
  auditEventSchema as controllerAuditEventSchema,
  catalogSchema as controllerCatalogSchema,
  dashboardSchema as controllerDashboardSchema,
  fromOperationPage,
  imageCandidateSchema as controllerImageCandidateSchema,
  imagePullSchema as controllerImagePullSchema,
  imageSchema as controllerImageSchema,
  instanceSchema as controllerInstanceSchema,
  instanceConfigurationPatchSchema as controllerInstanceConfigurationPatchSchema,
  operationSchema as controllerOperationSchema,
  operationTicketSchema as controllerOperationTicketSchema,
  operationStatusSchema as controllerOperationStatusSchema,
  operationTypeSchema as controllerOperationTypeSchema,
  gmsPayloadMatrixSchema as controllerGmsPayloadMatrixSchema,
  imageBuildSchema as controllerImageBuildSchema,
  proxyCheckSchema as controllerProxyCheckSchema,
  quarantineSchema as controllerQuarantineSchema,
  reconfigureResultSchema as controllerReconfigureResultSchema,
  redroidImageSchema as controllerRedroidImageSchema,
  provisionResultSchema as controllerProvisionResultSchema,
  deviceProfileSchema as controllerDeviceProfileSchema,
  proxyProfileSchema as controllerProxyProfileSchema,
  resourceProfileSchema as controllerResourceProfileSchema,
  toOffsetPage,
  type ControllerClient,
  type LifecycleAction,
} from "@redroid/controller-client";

import type { ArtifactRegistry } from "./automation/artifacts.js";
import type { AutomationEngine } from "./automation/engine.js";
import type { AutomationContentRegistry } from "./automation/contents.js";
import type { JobAuditSink } from "./automation/job-audit.js";
import { createJobAuditContext } from "./automation/job-audit.js";
import { createMcpScriptCatalog } from "./automation/mcp-script-tools.js";
import type { ScriptRegistry } from "./automation/scripts.js";
import type { ScheduleRegistry } from "./automation/schedules.js";
import type { ModelConfigRegistry } from "./automation/model-configs.js";
import type { AgentRunRegistry } from "./automation/agent-runs.js";
import type { WebhookRegistry } from "./automation/webhooks.js";
import { hashOpaqueSecret } from "./auth/crypto.js";
import { PlatformError } from "./auth/errors.js";
import type { AuthenticatedActor, RequestEvidence } from "./auth/model.js";
import { AuthService, SESSION_COOKIE } from "./auth/service.js";
import {
  loginMobile,
  logoutMobile,
  mobileLoginRoute,
  mobileLogoutRoute,
} from "./auth/mobile-login.js";
import { PlatformMetricsRegistry } from "./metrics.js";
import { createBridgeDevicePort } from "./mcp-bridge-device.js";
import { handleMcpRequest, type McpJsonRpcRequest } from "./mcp-http.js";
import type {
  DeviceLease as McpDeviceLease,
  PlatformPort as McpPlatformPort,
  VisionPort,
} from "@redroid/mcp-tools";
import type { PlatformOperations } from "./operations.js";
import type { Phase3Service } from "./phase3/service.js";
import { registerLicenseRoutes } from "./license/license-routes.js";
import type { MobileConfigService } from "./mobile/mobile-config.js";
import {
  registerDiagnosticsRoutes,
  type MobileDiagnosticsService,
} from "./mobile/mobile-diagnostics.js";
import {
  MobileInboxService,
  readAnnouncement,
  registerInboxRoutes,
} from "./mobile/mobile-inbox.js";
import { registerMobileRoutes } from "./mobile/mobile-routes.js";
import {
  registerPairingRoutes,
  type MobilePairingService,
} from "./mobile/mobile-pairing.js";
import type { MobileTrustService } from "./mobile/mobile-trust.js";
import type { LicenseService } from "./license/license-service.js";
import { withPlatformTemplates } from "./automation/vision-templates.js";

export const controlAuditActionSchema = z.enum([
  "stf.control.clipboard-read",
  "stf.control.clipboard-write",
  "stf.control.app-install",
  "stf.control.app-launch",
  "stf.control.app-stop",
  "stf.control.app-uninstall",
  "stf.control.app-clear-data",
  "stf.control.shell-open",
  "stf.control.shell-command",
  "stf.control.shell-close",
  "stf.control.url-open",
  "stf.control.remote-debug-open",
  "stf.control.remote-debug-close",
  "stf.control.logcat-start",
  "stf.control.logcat-stop",
  "stf.control.logcat-clear-view",
  "stf.control.logcat-export",
  "stf.control.screenshot-capture",
  "stf.control.screenshot-list",
  "stf.control.screenshot-clear",
  "stf.control.file-list",
  "stf.control.file-download",
  "stf.control.file-upload",
  "stf.control.file-store",
  "stf.control.android-power-off",
  "stf.control.settings-shortcut",
  "stf.control.advanced-input",
  "stf.control.port-forward-list",
  "stf.control.port-forward-create",
  "stf.control.port-forward-remove",
  "stf.control.android-reboot",
  "stf.control.device-setting",
  "stf.control.store-account-list",
  "stf.control.store-account-remove",
  "stf.control.store-account-add",
  "stf.control.stream-open",
  "stf.control.stream-close",
  "stf.control.remote-adb-connect",
  "stf.control.remote-adb-disconnect",
]);

const emptySchema = z.object({}).strict();
const permissionListSchema = z
  .object({ permissions: z.array(permissionSummarySchema) })
  .strict();
const userListSchema = z.object({ users: z.array(userSummarySchema) }).strict();
const roleListSchema = z.object({ roles: z.array(roleSummarySchema) }).strict();
const menuListSchema = z.object({ menus: z.array(menuSummarySchema) }).strict();
const auditEventListSchema = z
  .object({ events: z.array(auditEventSummarySchema) })
  .strict();
const loginEventListSchema = z
  .object({ events: z.array(loginEventSummarySchema) })
  .strict();
const controllerStateSchema = z
  .object({
    stf: z.literal("unavailable"),
    observedAt: z.string().datetime(),
    source: z.literal("controller"),
  })
  .strict();
const controllerInstanceViewSchema = controllerInstanceSchema.extend({
  integration: controllerStateSchema,
});
const controllerListSchema = z
  .object({ instances: z.array(controllerInstanceViewSchema) })
  .strict();
const controllerOperationListSchema = z
  .object({ operations: z.array(controllerOperationSchema) })
  .strict();
const controllerImageCandidateListSchema = z
  .object({ candidates: z.array(controllerImageCandidateSchema) })
  .strict();
const controllerRedroidImageListSchema = z
  .object({ images: z.array(controllerRedroidImageSchema) })
  .strict();
const controllerImageBuildListSchema = z
  .object({ builds: z.array(controllerImageBuildSchema) })
  .strict();
const controllerQuarantineListSchema = z
  .object({ quarantines: z.array(controllerQuarantineSchema) })
  .strict();
const controllerAuditListSchema = z
  .object({ events: z.array(controllerAuditEventSchema) })
  .strict();
const platformPaginationSchema = z
  .object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  })
  .strict();
const idParameter = z.object({ id: z.uuid() });
/**
 * Optional at the schema layer, mandatory at the runtime layer for anyone who
 * authenticates with the cookie: `phase3Mutation` calls `verifyCsrf`, which
 * rejects a missing token outright. Declaring it required here instead would
 * 400 every bearer caller before the handler could decide, since a CLI holds
 * no CSRF token and needs none.
 */
const csrfHeaders = z.object({
  "x-csrf-token": z.string().min(43).optional(),
});
const navigationOpenApiLeafSchema = z
  .object({
    id: z.uuid(),
    type: z.enum(["group", "page", "external"]),
    nameKey: z.string(),
    path: z.string().nullable(),
    icon: z.string().nullable(),
    permissionCode: permissionCodeSchema.nullable(),
    activeMatch: z.string().nullable(),
    children: z.array(z.string()).max(0),
  })
  .strict();
const navigationOpenApiItemSchema = navigationOpenApiLeafSchema.extend({
  children: z.array(navigationOpenApiLeafSchema),
});
const navigationOpenApiSchema = z
  .object({ navigation: z.array(navigationOpenApiItemSchema) })
  .strict();
const authContextOpenApiSchema = authContextSchema
  .omit({ navigation: true })
  .extend({ navigation: z.array(navigationOpenApiItemSchema) });
const livenessSchema = z.object({ status: z.literal("ok") }).strict();
const readinessSchema = z
  .object({
    status: z.literal("ready"),
    migrationCount: z.number().int().nonnegative(),
    permissionCount: z.number().int().nonnegative(),
    roleCount: z.number().int().nonnegative(),
    menuCount: z.number().int().nonnegative(),
    activeSuperAdminCount: z.number().int().positive(),
  })
  .strict();

const jsonResponse = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const standardErrors = {
  400: jsonResponse(apiErrorSchema, "Validation failed."),
  401: jsonResponse(
    apiErrorSchema,
    "Authentication is required or the session is invalid.",
  ),
  403: jsonResponse(
    apiErrorSchema,
    "Origin, CSRF, account state, or permission rejected the request.",
  ),
  404: jsonResponse(apiErrorSchema, "Target was not found."),
  409: jsonResponse(apiErrorSchema, "Mutation conflicts with current state."),
  429: jsonResponse(apiErrorSchema, "Shared login rate limit was exceeded."),
} as const;

const livenessRoute = createRoute({
  method: "get",
  path: "/health/live",
  tags: ["health"],
  responses: { 200: jsonResponse(livenessSchema, "Process is alive.") },
});

const readinessRoute = createRoute({
  method: "get",
  path: "/health/ready",
  tags: ["health"],
  responses: {
    200: jsonResponse(
      readinessSchema,
      "PostgreSQL schema and required seed are ready.",
    ),
    503: jsonResponse(
      apiErrorSchema,
      "PostgreSQL or required schema/seed is not ready.",
    ),
  },
});

const metricsRoute = createRoute({
  method: "get",
  path: "/metrics",
  tags: ["health"],
  responses: {
    200: {
      description:
        "Prometheus text exposition without secrets or raw identities.",
      content: { "text/plain": { schema: z.string() } },
    },
  },
});

const loginRoute = createRoute({
  method: "post",
  path: "/api/v1/auth/login",
  tags: ["auth"],
  request: {
    body: { content: { "application/json": { schema: loginRequestSchema } } },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(authContextOpenApiSchema),
      "Opaque server session created; no access or refresh token is returned.",
    ),
    400: standardErrors[400],
    401: standardErrors[401],
    403: standardErrors[403],
    429: standardErrors[429],
  },
});

/**
 * Exchanges an API token for a session, for callers that have no cookie jar.
 * The session token comes back in the body rather than a `Set-Cookie`, and the
 * caller sends it as `Authorization: Bearer` from then on. No CSRF token is
 * issued with it because a bearer credential is not ambient — see
 * `bearerSessionToken`.
 */
const apiTokenSessionRoute = createRoute({
  method: "post",
  path: "/api/v1/auth/api-token-session",
  tags: ["auth"],
  responses: {
    201: jsonResponse(
      apiSuccessSchema(apiTokenSessionSchema),
      "Session minted from an API token, capped at that token's scopes.",
    ),
    400: standardErrors[400],
    401: standardErrors[401],
    403: standardErrors[403],
    429: standardErrors[429],
  },
});

const sessionRoute = createRoute({
  method: "get",
  path: "/api/v1/auth/session",
  tags: ["auth"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(authContextOpenApiSchema),
      "Current profile, authorization, navigation, session expiry, and rotated CSRF token.",
    ),
    401: standardErrors[401],
  },
});

const logoutRoute = createRoute({
  method: "post",
  path: "/api/v1/auth/logout",
  tags: ["auth"],
  request: { headers: z.object({ "x-csrf-token": z.string().min(43) }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Server session revoked and cookie expired.",
    ),
    ...standardErrors,
  },
});

const changePasswordRoute = createRoute({
  method: "post",
  path: "/api/v1/auth/change-password",
  tags: ["auth"],
  request: {
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: changePasswordRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Password changed and all server sessions revoked.",
    ),
    400: standardErrors[400],
    401: standardErrors[401],
    403: standardErrors[403],
    409: standardErrors[409],
  },
});

const profileRoute = createRoute({
  method: "get",
  path: "/api/v1/profile",
  tags: ["profile"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(profileSchema),
      "Current profile and effective permissions.",
    ),
    401: standardErrors[401],
  },
});

const navigationRoute = createRoute({
  method: "get",
  path: "/api/v1/navigation",
  tags: ["profile"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(navigationOpenApiSchema),
      "Server-filtered menu projection.",
    ),
    401: standardErrors[401],
  },
});

const permissionsRoute = createRoute({
  method: "get",
  path: "/api/v1/permissions",
  tags: ["rbac"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(permissionListSchema),
      "Platform permission catalog.",
    ),
    401: standardErrors[401],
    403: standardErrors[403],
  },
});

const createPermissionRoute = createRoute({
  method: "post",
  path: "/api/v1/permissions",
  tags: ["rbac"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: createPermissionRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(permissionSummarySchema),
      "Permission created.",
    ),
    ...standardErrors,
  },
});

const usersRoute = createRoute({
  method: "get",
  path: "/api/v1/users",
  tags: ["users"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(userListSchema),
      "Authorized user list.",
    ),
    401: standardErrors[401],
    403: standardErrors[403],
  },
});

const createUserRoute = createRoute({
  method: "post",
  path: "/api/v1/users",
  tags: ["users"],
  request: {
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: createUserRequestSchema } },
    },
  },
  responses: {
    201: jsonResponse(apiSuccessSchema(userSummarySchema), "User created."),
    ...standardErrors,
  },
});

const resetPasswordRoute = createRoute({
  method: "post",
  path: "/api/v1/users/{id}/actions/reset-password",
  tags: ["users"],
  request: {
    params: idParameter,
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: resetPasswordRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(temporaryCredentialSchema),
      "One-time display of a generated temporary password.",
    ),
    ...standardErrors,
  },
});

const disableUserRoute = createRoute({
  method: "post",
  path: "/api/v1/users/{id}/actions/disable",
  tags: ["users"],
  request: {
    params: idParameter,
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: disableUserRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "User disabled and all sessions revoked.",
    ),
    ...standardErrors,
  },
});

const enableUserRoute = createRoute({
  method: "post",
  path: "/api/v1/users/{id}/actions/enable",
  tags: ["users"],
  request: {
    params: idParameter,
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: enableUserRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(apiSuccessSchema(emptySchema), "User enabled."),
    ...standardErrors,
  },
});

const deleteUserRoute = createRoute({
  method: "delete",
  path: "/api/v1/users/{id}",
  tags: ["users"],
  request: {
    params: idParameter,
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: deleteUserRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "User soft-deleted and sessions revoked.",
    ),
    ...standardErrors,
  },
});

const assignUserRolesRoute = createRoute({
  method: "put",
  path: "/api/v1/users/{id}/roles",
  tags: ["users"],
  request: {
    params: idParameter,
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: assignUserRolesRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "User role set replaced and authorization version advanced.",
    ),
    ...standardErrors,
  },
});

const rolesRoute = createRoute({
  method: "get",
  path: "/api/v1/roles",
  tags: ["rbac"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(roleListSchema),
      "Authorized role list.",
    ),
    401: standardErrors[401],
    403: standardErrors[403],
  },
});

const createRoleRoute = createRoute({
  method: "post",
  path: "/api/v1/roles",
  tags: ["rbac"],
  request: {
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: createRoleRequestSchema } },
    },
  },
  responses: {
    201: jsonResponse(apiSuccessSchema(roleSummarySchema), "Role created."),
    ...standardErrors,
  },
});

const updateRoleRoute = createRoute({
  method: "patch",
  path: "/api/v1/roles/{id}",
  tags: ["rbac"],
  request: {
    params: idParameter,
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: updateRoleRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(roleSummarySchema),
      "Role updated; affected users receive a new authorization version.",
    ),
    ...standardErrors,
  },
});

const menusRoute = createRoute({
  method: "get",
  path: "/api/v1/menus",
  tags: ["rbac"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(menuListSchema),
      "Authorized menu list.",
    ),
    401: standardErrors[401],
    403: standardErrors[403],
  },
});

const createMenuRoute = createRoute({
  method: "post",
  path: "/api/v1/menus",
  tags: ["rbac"],
  request: {
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: createMenuRequestSchema } },
    },
  },
  responses: {
    201: jsonResponse(apiSuccessSchema(menuSummarySchema), "Menu created."),
    ...standardErrors,
  },
});

const updateMenuRoute = createRoute({
  method: "patch",
  path: "/api/v1/menus/{id}",
  tags: ["rbac"],
  request: {
    params: idParameter,
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: updateMenuRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(menuSummarySchema),
      "Menu projection updated.",
    ),
    ...standardErrors,
  },
});

const auditEventsRoute = createRoute({
  method: "get",
  path: "/api/v1/audit-events",
  tags: ["audit"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(auditEventListSchema),
      "Newest immutable platform audit events.",
    ),
    401: standardErrors[401],
    403: standardErrors[403],
  },
});

const loginEventsRoute = createRoute({
  method: "get",
  path: "/api/v1/login-events",
  tags: ["audit"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(loginEventListSchema),
      "Newest platform login events.",
    ),
    401: standardErrors[401],
    403: standardErrors[403],
  },
});

const controllerQueryErrors = {
  401: standardErrors[401],
  403: standardErrors[403],
  404: standardErrors[404],
  502: jsonResponse(
    apiErrorSchema,
    "Controller response violated its contract.",
  ),
  503: jsonResponse(
    apiErrorSchema,
    "Controller read integration is disabled or unavailable.",
  ),
} as const;
const controllerDashboardRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/dashboard",
  tags: ["controller-read"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerDashboardSchema),
      "Controller dashboard read model.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerInstancesRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/instances",
  tags: ["controller-read"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerListSchema),
      "Controller instances with explicit unavailable STF state.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerInstanceRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/instances/{id}",
  tags: ["controller-read"],
  request: { params: z.object({ id: z.string().min(1).max(128) }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerInstanceViewSchema),
      "Controller instance detail.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerCatalogRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/catalog",
  tags: ["controller-read"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerCatalogSchema),
      "Controller catalog read model.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerImageCandidatesRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/catalog/image-candidates",
  tags: ["controller-read"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerImageCandidateListSchema),
      "Controller image discovery candidates.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerRedroidImagesRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/catalog/redroid-images",
  tags: ["controller-read"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerRedroidImageListSchema),
      "Controller-observed reDroid image state.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerImageBuildsRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/catalog/image-builds",
  tags: ["controller-read"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerImageBuildListSchema),
      "Image builds this Controller process has run.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerGmsPayloadsRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/catalog/gms-payloads",
  tags: ["controller-read"],
  request: {
    query: z.object({
      base: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*@sha256:[a-f0-9]{64}$/)
        .optional(),
      version: z
        .string()
        .regex(/^[0-9]+(\.[0-9]+){0,2}$/)
        .optional(),
    }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerGmsPayloadMatrixSchema),
      "Which GApps payloads are published per architecture.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerOperationsRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/operations",
  tags: ["controller-read"],
  request: {
    query: z.object({
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(20),
      status: controllerOperationStatusSchema.optional(),
      type: controllerOperationTypeSchema.optional(),
      instanceId: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Controller durable operations with Platform pagination.",
      content: {
        "application/json": {
          schema: z.object({
            data: controllerOperationListSchema,
            pagination: platformPaginationSchema,
            meta: z.object({
              requestId: z.string(),
              correlationId: z.string(),
            }),
          }),
        },
      },
    },
    ...controllerQueryErrors,
  },
});
const controllerOperationRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/operations/{id}",
  tags: ["controller-read"],
  request: { params: z.object({ id: z.string().min(1).max(128) }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerOperationSchema),
      "Controller durable operation detail.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerQuarantinesRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/quarantines",
  tags: ["controller-read"],
  request: {
    query: z.object({
      status: z
        .enum(["reserved", "moved", "cleaning", "cleaned", "failed"])
        .optional(),
      limit: z.coerce.number().int().min(1).max(1000).default(200),
    }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerQuarantineListSchema),
      "Controller quarantine ledger.",
    ),
    ...controllerQueryErrors,
  },
});
const controllerAuditRoute = createRoute({
  method: "get",
  path: "/api/v1/controller/audit",
  tags: ["controller-read"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerAuditListSchema),
      "Controller audit events.",
    ),
    ...controllerQueryErrors,
  },
});
const idempotencyHeaders = csrfHeaders.extend({
  "idempotency-key": z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
});
const phase3Errors = {
  ...standardErrors,
  502: jsonResponse(
    apiErrorSchema,
    "Bridge or STF returned an invalid response.",
  ),
  503: jsonResponse(
    apiErrorSchema,
    "Phase 3 feature or provider is unavailable.",
  ),
} as const;
const poolInstancesRoute = createRoute({
  method: "get",
  path: "/api/v1/pool/instances",
  tags: ["phase3-pool"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ instances: z.array(poolInstanceSchema) }).strict(),
      ),
      "Controller and STF aggregate instance pool.",
    ),
    ...phase3Errors,
  },
});
const groupsRoute = createRoute({
  method: "get",
  path: "/api/v1/groups",
  tags: ["phase3-groups"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ groups: z.array(groupSummarySchema) }).strict(),
      ),
      "Resource-authorized STF groups.",
    ),
    ...phase3Errors,
  },
});
const createGroupRoute = createRoute({
  method: "post",
  path: "/api/v1/groups",
  tags: ["phase3-groups"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: { "application/json": { schema: groupWriteRequestSchema } },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(groupSummarySchema),
      "Group created through STF v3.7.9 system owner.",
    ),
    ...phase3Errors,
  },
});
const groupRoute = createRoute({
  method: "get",
  path: "/api/v1/groups/{id}",
  tags: ["phase3-groups"],
  request: { params: z.object({ id: z.string().min(1).max(255) }) },
  responses: {
    200: jsonResponse(apiSuccessSchema(groupSummarySchema), "Group detail."),
    ...phase3Errors,
  },
});
const updateGroupRoute = createRoute({
  method: "patch",
  path: "/api/v1/groups/{id}",
  tags: ["phase3-groups"],
  request: {
    headers: idempotencyHeaders.extend({ "if-match": z.string().length(64) }),
    params: z.object({ id: z.string().min(1).max(255) }),
    body: {
      content: { "application/json": { schema: groupWriteRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(groupSummarySchema),
      "Group updated with optimistic concurrency.",
    ),
    ...phase3Errors,
  },
});
const deleteGroupRoute = createRoute({
  method: "delete",
  path: "/api/v1/groups/{id}",
  tags: ["phase3-groups"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(255) }),
    body: {
      content: {
        "application/json": {
          schema: z.object({ confirm: z.string().min(1) }).strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Group deleted without Controller mutation.",
    ),
    ...phase3Errors,
  },
});
const bookingsRoute = createRoute({
  method: "get",
  path: "/api/v1/bookings",
  tags: ["phase3-bookings"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ bookings: z.array(bookingSummarySchema) }).strict(),
      ),
      "Booking/time view derived from STF transient groups.",
    ),
    ...phase3Errors,
  },
});
const createBookingRoute = createRoute({
  method: "post",
  path: "/api/v1/bookings",
  tags: ["phase3-bookings"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: { "application/json": { schema: groupWriteRequestSchema } },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(groupSummarySchema),
      "STF v3.7.9 time group booking created.",
    ),
    ...phase3Errors,
  },
});
const updateBookingRoute = createRoute({
  method: "patch",
  path: "/api/v1/bookings/{id}",
  tags: ["phase3-bookings"],
  request: {
    headers: idempotencyHeaders.extend({ "if-match": z.string().length(64) }),
    params: z.object({ id: z.string().min(1).max(255) }),
    body: {
      content: { "application/json": { schema: groupWriteRequestSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(groupSummarySchema),
      "Booking updated with STF conflict semantics.",
    ),
    ...phase3Errors,
  },
});
const deleteBookingRoute = createRoute({
  method: "delete",
  path: "/api/v1/bookings/{id}",
  tags: ["phase3-bookings"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(255) }),
    body: {
      content: {
        "application/json": {
          schema: z.object({ confirm: z.string().min(1) }).strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Booking deleted without Controller mutation.",
    ),
    ...phase3Errors,
  },
});
const controlSessionsRoute = createRoute({
  method: "get",
  path: "/api/v1/control-sessions",
  tags: ["phase3-control"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ sessions: z.array(controlSessionSchema) }).strict(),
      ),
      "Visible control sessions.",
    ),
    ...phase3Errors,
  },
});
const createControlSessionRoute = createRoute({
  method: "post",
  path: "/api/v1/control-sessions",
  tags: ["phase3-control"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": { schema: createControlSessionRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(controlSessionSchema),
      "Unique control session acquired; data plane remains Phase 4.",
    ),
    ...phase3Errors,
  },
});
const heartbeatControlSessionRoute = createRoute({
  method: "post",
  path: "/api/v1/control-sessions/{id}/heartbeat",
  tags: ["phase3-control"],
  request: { headers: csrfHeaders, params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Control heartbeat accepted.",
    ),
    ...phase3Errors,
  },
});
const listAutomationJobsRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/jobs",
  tags: ["automation"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ jobs: z.array(automationJobSummarySchema) }).strict(),
      ),
      "Automation jobs.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation engine is unavailable."),
  },
});
const createAutomationJobRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/jobs",
  tags: ["automation"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": { schema: createAutomationJobRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(automationJobViewSchema),
      "Automation job accepted.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation engine is unavailable."),
  },
});
const automationDryRunRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/dry-run",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: automationDryRunRequestSchema },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationDryRunResultSchema),
      "Dry-run classification of executable, inapplicable, and unknown targets.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation engine is unavailable."),
  },
});
const retryFailedAutomationJobRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/jobs/{id}/retry-failed",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationJobViewSchema),
      "Failed devices re-queued.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation engine is unavailable."),
  },
});
const automationJobRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/jobs/{id}",
  tags: ["automation"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationJobViewSchema),
      "Automation job with per-device runs and queue depth.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation engine is unavailable."),
  },
});
const listAutomationJobArtifactsRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/jobs/{id}/artifacts",
  tags: ["automation"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ artifacts: z.array(automationArtifactSchema) }).strict(),
      ),
      "Automation job artifacts, including expired metadata.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation artifacts are unavailable."),
  },
});
const automationArtifactContentRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/artifacts/{id}/content",
  tags: ["automation"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: "Artifact bytes.",
      content: {
        "application/octet-stream": {
          schema: z.string().openapi({ format: "binary" }),
        },
      },
    },
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation artifacts are unavailable."),
  },
});
const cancelAutomationJobRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/jobs/{id}/cancel",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Automation job cancelled.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation engine is unavailable."),
  },
});
const listAutomationScriptsRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/scripts",
  tags: ["automation"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ scripts: z.array(automationScriptSummarySchema) }).strict(),
      ),
      "Automation scripts.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation scripts are unavailable."),
  },
});
const createAutomationScriptRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/scripts",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: createAutomationScriptRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(automationScriptViewSchema),
      "Automation script draft created.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation scripts are unavailable."),
  },
});
const automationScriptRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/scripts/{id}",
  tags: ["automation"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationScriptViewSchema),
      "Automation script with version list.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation scripts are unavailable."),
  },
});
const createAutomationScriptVersionRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/scripts/{id}/versions",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        "application/json": {
          schema: createAutomationScriptVersionRequestSchema,
        },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(automationScriptViewSchema),
      "Unpublished script version created.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation scripts are unavailable."),
  },
});
const publishAutomationScriptRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/scripts/{id}/publish",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        "application/json": { schema: publishAutomationScriptRequestSchema },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationScriptViewSchema),
      "Specified script version published.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation scripts are unavailable."),
  },
});
const deleteAutomationScriptRoute = createRoute({
  method: "delete",
  path: "/api/v1/automation/scripts/{id}",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Script deleted: gone from lists, MCP tools and new runs; versions kept for past jobs.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation scripts are unavailable."),
  },
});
const runAutomationScriptRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/scripts/{id}/run",
  tags: ["automation"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        "application/json": { schema: runAutomationScriptRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(automationJobViewSchema),
      "Published script accepted as a script.run job.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation scripts are unavailable."),
  },
});
const listAutomationSchedulesRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/schedules",
  tags: ["automation"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ schedules: z.array(automationScheduleSchema) }).strict(),
      ),
      "Automation schedules.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation schedules are unavailable."),
  },
});
const createAutomationScheduleRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/schedules",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: createAutomationScheduleRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(automationScheduleSchema),
      "Automation schedule created.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation schedules are unavailable."),
  },
});
const automationScheduleRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/schedules/{id}",
  tags: ["automation"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationScheduleSchema),
      "Automation schedule.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation schedules are unavailable."),
  },
});
const deleteAutomationScheduleRoute = createRoute({
  method: "delete",
  path: "/api/v1/automation/schedules/{id}",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Automation schedule deleted.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation schedules are unavailable."),
  },
});
const listAutomationWebhooksRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/webhooks",
  tags: ["automation"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ webhooks: z.array(automationWebhookSchema) }).strict(),
      ),
      "Automation job webhooks.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation webhooks are unavailable."),
  },
});
const createAutomationWebhookRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/webhooks",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: createAutomationWebhookRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(automationWebhookCreatedSchema),
      "Automation webhook created. Signing secret is returned once.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation webhooks are unavailable."),
  },
});
const automationWebhookRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/webhooks/{id}",
  tags: ["automation"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationWebhookSchema),
      "Automation webhook.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation webhooks are unavailable."),
  },
});
const deleteAutomationWebhookRoute = createRoute({
  method: "delete",
  path: "/api/v1/automation/webhooks/{id}",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Automation webhook deleted.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation webhooks are unavailable."),
  },
});
const uploadAutomationContentRoute = createRoute({
  method: "post",
  path: "/api/v1/automation/contents",
  tags: ["automation"],
  description:
    "Upload an APK or file for automation jobs. The raw bytes are the body; the file name goes in x-file-name (URI-encoded). Not bound to any device: one upload can be installed on every target of a batch job.",
  request: {
    headers: csrfHeaders.extend({ "x-file-name": z.string().optional() }),
    query: z.object({ kind: automationContentKindSchema.default("apk") }),
    body: {
      content: {
        "application/octet-stream": {
          schema: z.any().openapi({ type: "string", format: "binary" }),
        },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(automationContentSchema),
      "Automation content stored.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation content is unavailable."),
  },
});
const listAutomationContentsRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/contents",
  tags: ["automation"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ contents: z.array(automationContentSchema) }).strict(),
      ),
      "The caller's automation content.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation content is unavailable."),
  },
});
const deleteAutomationContentRoute = createRoute({
  method: "delete",
  path: "/api/v1/automation/contents/{id}",
  tags: ["automation"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(automationContentSchema),
      "Automation content deleted.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation content is unavailable."),
  },
});
const listAgentModelChoicesRoute = createRoute({
  method: "get",
  path: "/api/v1/agent/models",
  tags: ["agent"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ models: z.array(agentModelChoiceSchema) }).strict(),
      ),
      "Models a run can use: id, name and model id only.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent model configs are unavailable."),
  },
});
const listAgentModelConfigsRoute = createRoute({
  method: "get",
  path: "/api/v1/agent/model-configs",
  tags: ["agent"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ configs: z.array(agentModelConfigSchema) }).strict(),
      ),
      "Agent model configs. API keys are masked.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent model configs are unavailable."),
  },
});
const createAgentModelConfigRoute = createRoute({
  method: "post",
  path: "/api/v1/agent/model-configs",
  tags: ["agent"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: createAgentModelConfigRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(agentModelConfigSchema),
      "Agent model config created. API key is masked.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent model configs are unavailable."),
  },
});
const agentModelConfigRoute = createRoute({
  method: "get",
  path: "/api/v1/agent/model-configs/{id}",
  tags: ["agent"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(agentModelConfigSchema),
      "Agent model config. API key is masked.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent model configs are unavailable."),
  },
});
const updateAgentModelConfigRoute = createRoute({
  method: "patch",
  path: "/api/v1/agent/model-configs/{id}",
  tags: ["agent"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        "application/json": { schema: updateAgentModelConfigRequestSchema },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(agentModelConfigSchema),
      "Agent model config updated. API key is masked.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent model configs are unavailable."),
  },
});
const deleteAgentModelConfigRoute = createRoute({
  method: "delete",
  path: "/api/v1/agent/model-configs/{id}",
  tags: ["agent"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Agent model config deleted.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent model configs are unavailable."),
  },
});
const listAgentRunsRoute = createRoute({
  method: "get",
  path: "/api/v1/agent/runs",
  tags: ["agent"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ runs: z.array(agentRunSummarySchema) }).strict(),
      ),
      "Agent runs.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent runs are unavailable."),
  },
});
const createAgentRunRoute = createRoute({
  method: "post",
  path: "/api/v1/agent/runs",
  tags: ["agent"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: createAgentRunRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(agentRunViewSchema),
      "Agent run queued.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent runs are unavailable."),
  },
});
const agentRunRoute = createRoute({
  method: "get",
  path: "/api/v1/agent/runs/{id}",
  tags: ["agent"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(agentRunViewSchema),
      "Agent run with retained steps.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent runs are unavailable."),
  },
});
const cancelAgentRunRoute = createRoute({
  method: "post",
  path: "/api/v1/agent/runs/{id}/cancel",
  tags: ["agent"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(agentRunViewSchema),
      "Agent run cancel requested.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent runs are unavailable."),
  },
});
const takeoverAgentRunRoute = createRoute({
  method: "post",
  path: "/api/v1/agent/runs/{id}/takeover",
  tags: ["agent"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(agentRunViewSchema),
      "Human control acquired for the agent instance.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent runs are unavailable."),
  },
});
const materializeAgentRunRoute = createRoute({
  method: "post",
  path: "/api/v1/agent/runs/{id}/materialize",
  tags: ["agent"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(materializeAgentRunResultSchema),
      "Successful agent trajectory saved as a script draft.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Agent runs are unavailable."),
  },
});
const instanceReadyRunRoute = createRoute({
  method: "get",
  path: "/api/v1/automation/instances/{instanceId}/ready-run",
  tags: ["automation"],
  request: { params: z.object({ instanceId: z.string().min(1).max(128) }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ run: automationInstanceReadyRunSchema.nullable() }).strict(),
      ),
      "Preset instance.ready job for this instance, if any.",
    ),
    ...standardErrors,
    503: jsonResponse(apiErrorSchema, "Automation schedules are unavailable."),
  },
});
const ticketControlSessionRoute = createRoute({
  method: "post",
  path: "/api/v1/control-sessions/{id}/ticket",
  tags: ["phase3-control"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
    // Required: an absent body is otherwise not validated at all, and the
    // handler then read `capabilities` of undefined (a 500 for 2.0.2 Apps).
    body: {
      required: true,
      content: {
        "application/json": { schema: issueControlTicketRequestSchema },
      },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(controlTicketSchema),
      "One-time versioned Phase 4 control ticket.",
    ),
    ...phase3Errors,
  },
});
const workspaceControlSessionRoute = createRoute({
  method: "get",
  path: "/api/v1/control-sessions/{id}/workspace",
  tags: ["phase4-workspace"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(workspaceSessionSchema),
      "Server-authoritative workspace and capability state.",
    ),
    ...phase3Errors,
  },
});
const reprobeControlSessionRoute = createRoute({
  method: "post",
  path: "/api/v1/control-sessions/{id}/capabilities:reprobe",
  tags: ["phase5-control"],
  request: { headers: csrfHeaders, params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(workspaceSessionSchema),
      "Capability probe converged to supported or unsupported with a stale deadline.",
    ),
    ...phase3Errors,
  },
});
/**
 * Opening the endpoint is a POST on the control session, not on the console's
 * websocket, so anything holding the session — the workspace, the CLI, a CI
 * job — can ask for it and none of them can revoke another's device.
 */
const openRemoteAdbRoute = createRoute({
  method: "post",
  path: "/api/v1/control-sessions/{id}/remote-adb",
  tags: ["phase5-control"],
  request: { headers: csrfHeaders, params: z.object({ id: z.uuid() }) },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(remoteAdbEndpointSchema),
      "Remote ADB endpoint for `adb connect`.",
    ),
    ...phase3Errors,
  },
});
/**
 * Reads the endpoint's live state. The console calls this on mount: without it
 * a reopened workspace reported "no endpoint" while scrcpy was still attached,
 * because the panel only ever knew what it had opened itself.
 */
const readRemoteAdbRoute = createRoute({
  method: "get",
  path: "/api/v1/control-sessions/{id}/remote-adb",
  tags: ["phase5-control"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(remoteAdbStateSchema),
      "Whether STF currently has a remote ADB endpoint bound for this device.",
    ),
    ...phase3Errors,
  },
});
const listRemoteAdbRoute = createRoute({
  method: "get",
  path: "/api/v1/remote-adb",
  tags: ["phase5-control"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(remoteAdbListSchema),
      "Every remote ADB endpoint the caller may see.",
    ),
    ...phase3Errors,
  },
});
/**
 * Pins the endpoint open (no deadline, and the session survives without a
 * console heartbeat) or unpins it with a fresh window.
 */
const setRemoteAdbPermanentRoute = createRoute({
  method: "put",
  path: "/api/v1/control-sessions/{id}/remote-adb/permanent",
  tags: ["phase5-control"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
    body: {
      content: { "application/json": { schema: remoteAdbPermanentSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(remoteAdbStateSchema),
      "The endpoint's state after the change.",
    ),
    ...phase3Errors,
  },
});
const closeRemoteAdbRoute = createRoute({
  method: "delete",
  path: "/api/v1/control-sessions/{id}/remote-adb",
  tags: ["phase5-control"],
  request: { headers: csrfHeaders, params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(apiSuccessSchema(emptySchema), "Remote ADB revoked."),
    ...phase3Errors,
  },
});
const readSystemSettingsRoute = createRoute({
  method: "get",
  path: "/api/v1/system/settings",
  tags: ["system"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(systemSettingsSchema),
      "Platform-wide operational settings.",
    ),
    ...phase3Errors,
  },
});
const writeSystemSettingsRoute = createRoute({
  method: "put",
  path: "/api/v1/system/settings",
  tags: ["system"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": { schema: systemSettingsUpdateSchema },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(systemSettingsSchema),
      "Updated platform-wide operational settings.",
    ),
    ...phase3Errors,
  },
});
const releaseControlSessionRoute = createRoute({
  method: "delete",
  path: "/api/v1/control-sessions/{id}",
  tags: ["phase3-control"],
  request: { headers: csrfHeaders, params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Own control session released.",
    ),
    ...phase3Errors,
  },
});
const forceReleaseControlSessionRoute = createRoute({
  method: "post",
  path: "/api/v1/control-sessions/{id}/actions/force-release",
  tags: ["phase3-control"],
  request: {
    headers: csrfHeaders,
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              confirm: z.string().min(1),
              reason: z.string().min(3).max(255),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Control session force released.",
    ),
    ...phase3Errors,
  },
});
const adbKeysRoute = createRoute({
  method: "get",
  path: "/api/v1/adb-public-keys",
  tags: ["phase3-identities"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ keys: z.array(adbPublicKeySummarySchema) }).strict(),
      ),
      "Current user's ADB public key sync records.",
    ),
    ...phase3Errors,
  },
});
const createAdbKeyRoute = createRoute({
  method: "post",
  path: "/api/v1/adb-public-keys",
  tags: ["phase3-identities"],
  request: {
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: adbPublicKeyCreateSchema } },
    },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(adbPublicKeySummarySchema),
      "ADB public key synchronized through the shadow identity.",
    ),
    ...phase3Errors,
  },
});
const deleteAdbKeyRoute = createRoute({
  method: "delete",
  path: "/api/v1/adb-public-keys/{id}",
  tags: ["phase3-identities"],
  request: { headers: csrfHeaders, params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "ADB public key removed from STF and from the platform.",
    ),
    ...phase3Errors,
  },
});
const apiTokensRoute = createRoute({
  method: "get",
  path: "/api/v1/api-tokens",
  tags: ["phase5-system"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ tokens: z.array(apiTokenSummarySchema) }).strict(),
      ),
      "Current user's Platform API token records in the isolated Platform namespace.",
    ),
    ...phase3Errors,
  },
});
const createApiTokenRoute = createRoute({
  method: "post",
  path: "/api/v1/api-tokens",
  tags: ["phase5-system"],
  request: {
    headers: csrfHeaders,
    body: { content: { "application/json": { schema: apiTokenCreateSchema } } },
  },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(apiTokenCreatedSchema),
      "Platform API token returned once; only its hash is persisted.",
    ),
    ...phase3Errors,
  },
});
const revokeApiTokenRoute = createRoute({
  method: "delete",
  path: "/api/v1/api-tokens/{id}",
  tags: ["phase5-system"],
  request: { headers: csrfHeaders, params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Platform API token revoked.",
    ),
    ...phase3Errors,
  },
});
const preferencesRoute = createRoute({
  method: "get",
  path: "/api/v1/preferences",
  tags: ["phase5-system"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(preferenceSchema),
      "Current user's non-secret UI preferences.",
    ),
    ...phase3Errors,
  },
});
const updatePreferencesRoute = createRoute({
  method: "put",
  path: "/api/v1/preferences",
  tags: ["phase5-system"],
  request: {
    headers: csrfHeaders,
    body: { content: { "application/json": { schema: preferenceSchema } } },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(preferenceSchema),
      "Current user's non-secret UI preferences updated.",
    ),
    ...phase3Errors,
  },
});
const announcementRoute = createRoute({
  method: "get",
  path: "/api/v1/announcement",
  tags: ["phase5-system"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(announcementSchema),
      "Current platform announcement.",
    ),
    ...phase3Errors,
  },
});
const updateAnnouncementRoute = createRoute({
  method: "put",
  path: "/api/v1/announcement",
  tags: ["phase5-system"],
  request: {
    headers: csrfHeaders,
    body: {
      content: {
        "application/json": {
          schema: announcementSchema.omit({ updatedAt: true }),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(announcementSchema),
      "Platform announcement updated.",
    ),
    ...phase3Errors,
  },
});
const controllerMutationErrors = {
  ...standardErrors,
  502: controllerQueryErrors[502],
  503: controllerQueryErrors[503],
} as const;
const controllerCreateRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/instances",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              displayName: z.string().trim().min(1).max(80).optional(),
              imageId: z.string().min(1).max(128),
              resourceProfileId: z.string().min(1).max(128),
              proxyProfileId: z.string().min(1).max(128).optional(),
              deviceProfileId: z.string().min(1).max(128).optional(),
              publish: z.boolean(),
              automaticReclaim: z.boolean().optional(),
              ttlSeconds: z.number().int().positive().optional(),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    202: jsonResponse(
      apiSuccessSchema(controllerProvisionResultSchema),
      "Controller create operation accepted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerRenameRoute = createRoute({
  method: "patch",
  path: "/api/v1/controller/instances/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              displayName: z.string().trim().min(1).max(80),
              expectedUpdatedAt: z.string().datetime(),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerInstanceViewSchema),
      "Renamed instance.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerReconfigureRoute = createRoute({
  method: "patch",
  path: "/api/v1/controller/instances/{id}/configuration",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              expectedUpdatedAt: z.string().datetime(),
              acknowledgeImpact: z.boolean(),
              patch: controllerInstanceConfigurationPatchSchema,
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    202: jsonResponse(
      apiSuccessSchema(controllerReconfigureResultSchema),
      "Configuration stored and the applying operation scheduled.",
    ),
    ...controllerMutationErrors,
  },
});
const lifecycleActionSchema = z.enum([
  "start",
  "stop",
  "reset",
  "rebuild",
  "delete",
]);
const controllerActionRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/instances/{id}/actions/{action}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({
      id: z.string().min(1).max(128),
      action: lifecycleActionSchema,
    }),
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              expectedUpdatedAt: z.string().datetime(),
              confirm: z.string().optional(),
              acknowledgeDataLoss: z.boolean().optional(),
              resetData: z.boolean().optional(),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    202: jsonResponse(
      apiSuccessSchema(controllerOperationTicketSchema),
      "Lifecycle operation accepted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerPurgeRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/instances/{id}/purge",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              expectedUpdatedAt: z.string().datetime(),
              confirm: z.string(),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ instanceId: z.string(), status: z.literal("purged") }),
      ),
      "The deleted instance's record and operation history are gone.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerRenewRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/instances/{id}/lease/renew",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              ttlSeconds: z.number().int().positive(),
              expectedUpdatedAt: z.string().datetime(),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerInstanceViewSchema),
      "Lease renewed.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerCancelRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/operations/{id}/cancel",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerOperationSchema),
      "Cancellation requested.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerRequeueRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/quarantines/{id}/requeue",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: {
        "application/json": {
          schema: z
            .object({ confirm: z.string(), resetFailureBudget: z.boolean() })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(apiSuccessSchema(emptySchema), "Cleanup requeued."),
    ...controllerMutationErrors,
  },
});
const controllerImagePullRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/catalog/image-pulls",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": {
          schema: z.object({ reference: z.string().min(1).max(255) }).strict(),
        },
      },
    },
  },
  responses: {
    202: jsonResponse(
      apiSuccessSchema(controllerImagePullSchema),
      "Image pull accepted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerImagePullCancelRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/catalog/image-pulls/cancel",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": {
          schema: z.object({ reference: z.string().min(1).max(255) }).strict(),
        },
      },
    },
  },
  responses: {
    202: jsonResponse(
      apiSuccessSchema(controllerImagePullSchema),
      "Image pull cancellation accepted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerLocalImageRemoveRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/catalog/redroid-images/remove",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": {
          schema: z.object({ reference: z.string().min(1).max(255) }).strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ reference: z.string(), status: z.literal("removed") }),
      ),
      "Unimported local Docker image removed.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerImageBuildStartRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/catalog/image-builds",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              base: z
                .string()
                .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*@sha256:[a-f0-9]{64}$/),
              version: z.string().regex(/^[0-9]+(\.[0-9]+){0,2}$/),
              revision: z.number().int().min(1).max(999),
              withGms: z.boolean().default(false),
              gmsFallback: z.boolean().default(false),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    202: jsonResponse(
      apiSuccessSchema(controllerImageBuildSchema),
      "Image build accepted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerImageBuildCancelRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/catalog/image-builds/cancel",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": {
          schema: z.object({ tag: z.string().min(1).max(255) }).strict(),
        },
      },
    },
  },
  responses: {
    202: jsonResponse(
      apiSuccessSchema(
        z.object({ tag: z.string(), status: z.literal("canceling") }),
      ),
      "Image build cancellation accepted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerProxyCheckRoute = createRoute({
  method: "post",
  path: "/api/v1/controller/catalog/proxy-checks",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              mode: z.enum(["none", "http", "socks5"]),
              host: z.string().min(1).max(255).optional(),
              port: z.number().int().min(1).max(65535).optional(),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerProxyCheckSchema),
      "The upstream was probed.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerImageUpsertRoute = createRoute({
  method: "put",
  path: "/api/v1/controller/catalog/images/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: { "application/json": { schema: controllerImageSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerImageSchema),
      "Image catalog entry saved.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerImageDeleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/controller/catalog/images/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Image catalog entry deleted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerResourceDeleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/controller/catalog/resource-profiles/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(emptySchema),
      "Resource profile deleted.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerProxyDeleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/controller/catalog/proxy-profiles/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
  },
  responses: {
    200: jsonResponse(apiSuccessSchema(emptySchema), "Proxy profile deleted."),
    ...controllerMutationErrors,
  },
});
const controllerResourceUpsertRoute = createRoute({
  method: "put",
  path: "/api/v1/controller/catalog/resource-profiles/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: {
        "application/json": { schema: controllerResourceProfileSchema },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerResourceProfileSchema),
      "Resource profile saved.",
    ),
    ...controllerMutationErrors,
  },
});
const controllerProxyUpsertRoute = createRoute({
  method: "put",
  path: "/api/v1/controller/catalog/proxy-profiles/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: { "application/json": { schema: controllerProxyProfileSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerProxyProfileSchema),
      "Proxy profile saved.",
    ),
    ...controllerMutationErrors,
  },
});

const controllerDeviceUpsertRoute = createRoute({
  method: "put",
  path: "/api/v1/controller/catalog/device-profiles/{id}",
  tags: ["controller-write"],
  request: {
    headers: idempotencyHeaders,
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      content: {
        "application/json": { schema: controllerDeviceProfileSchema },
      },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(controllerDeviceProfileSchema),
      "Device profile saved.",
    ),
    ...controllerMutationErrors,
  },
});

export interface ControllerControlBarrier {
  assertNoActiveControl(instanceId: string): Promise<{
    mode: "phase2-no-bridge" | "phase3-active-session";
    activeSessions: 0;
  }>;
}

type Variables = {
  requestId: string;
  correlationId: string;
  actor: AuthenticatedActor;
};
type AppContext = Context<{ Variables: Variables }>;

export interface PlatformAppOptions {
  authService: AuthService;
  operations: PlatformOperations;
  controllerClient?: ControllerClient;
  controllerReadEnabled?: boolean;
  controllerWriteEnabled?: boolean;
  controllerControlBarrier?: ControllerControlBarrier;
  phase3Service?: Phase3Service;
  licenseService?: LicenseService;
  mobileConfig?: MobileConfigService;
  mobileTrust?: MobileTrustService;
  mobilePairing?: MobilePairingService;
  mobileInbox?: MobileInboxService;
  mobileDiagnostics?: MobileDiagnosticsService;
  automationEngine?: AutomationEngine;
  artifactRegistry?: ArtifactRegistry;
  scriptRegistry?: ScriptRegistry;
  jobAudit?: JobAuditSink;
  scheduleRegistry?: ScheduleRegistry;
  modelConfigRegistry?: ModelConfigRegistry;
  agentRunRegistry?: AgentRunRegistry;
  webhookRegistry?: WebhookRegistry;
  automationContents?: AutomationContentRegistry;
  vision?: VisionPort;
  bridgeServiceKey?: string;
  /** Bridge base URL, for the control channel the MCP endpoint opens. */
  bridgeBaseUrl?: string;
  /** Public origin for client download links. Unset withholds those links. */
  publicBaseUrl?: string;
  allowedOrigins: readonly string[];
  allowedHosts: readonly string[];
  trustedClientIpHeader?: string;
  requestLog?: (entry: {
    requestId: string;
    correlationId: string;
    method: string;
    route: string;
    status: number;
    durationMs: number;
  }) => void;
}

const requestIdentifier = (
  candidate: string | undefined,
  prefix: string,
): string =>
  candidate && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(candidate)
    ? candidate
    : `${prefix}_${randomUUID()}`;

export const createPlatformApp = (options: PlatformAppOptions) => {
  const metrics = new PlatformMetricsRegistry();
  const app = new OpenAPIHono<{ Variables: Variables }>({
    defaultHook: (result) => {
      if (result.success) return;
      throw new PlatformError("VALIDATION_FAILED", "请求格式不正确", 400);
    },
  });

  app.use("*", async (c, next) => {
    const startedAt = performance.now();
    const requestId = requestIdentifier(c.req.header("x-request-id"), "req");
    const correlationId = requestIdentifier(
      c.req.header("x-correlation-id"),
      "cor",
    );
    c.set("requestId", requestId);
    c.set("correlationId", correlationId);
    c.header("X-Request-ID", requestId);
    c.header("X-Correlation-ID", correlationId);
    c.header("Cache-Control", "no-store");
    await next();
    const route = c.req.routePath || "unmatched";
    const durationSeconds = (performance.now() - startedAt) / 1000;
    metrics.observeRequest(c.req.method, route, c.res.status, durationSeconds);
    options.requestLog?.({
      requestId,
      correlationId,
      method: c.req.method,
      route,
      status: c.res.status,
      durationMs: durationSeconds * 1000,
    });
  });

  const meta = (c: {
    get: (name: "requestId" | "correlationId") => string;
  }) => ({
    requestId: c.get("requestId"),
    correlationId: c.get("correlationId"),
  });

  const evidence = (c: AppContext): RequestEvidence => ({
    requestId: c.get("requestId"),
    correlationId: c.get("correlationId"),
    ipHash: hashOpaqueSecret(
      c.req.header(options.trustedClientIpHeader ?? "x-real-ip") ?? "unknown",
    ),
    userAgentSummary: c.req.header("user-agent")?.slice(0, 255) ?? null,
  });

  const enforceBrowserMutationBoundary = (c: AppContext): void => {
    const origin = c.req.header("origin");
    const host = c.req.header("host")?.toLowerCase();
    if (!origin || !options.allowedOrigins.includes(origin)) {
      throw new PlatformError("ORIGIN_NOT_ALLOWED", "请求来源不受信任", 403);
    }
    if (!host || !options.allowedHosts.includes(host)) {
      throw new PlatformError("HOST_NOT_ALLOWED", "请求主机不受信任", 403);
    }
  };

  /**
   * A session token presented in `Authorization: Bearer` rather than in the
   * cookie. Only a non-browser caller can set that header cross-origin — the
   * browser refuses without a CORS preflight this API never grants — so a
   * bearer request cannot be forged by a page the way an ambient cookie can.
   * That, and only that, is why the CSRF and origin checks below are keyed on
   * it: the defence they provide is against ambient credentials, and a bearer
   * token is not one.
   */
  const bearerSessionToken = (c: AppContext): string | null => {
    const authorization = c.req.header("authorization") ?? "";
    if (!authorization.startsWith("Bearer ")) return null;
    const value = authorization.slice(7).trim();
    return value === "" ? null : value;
  };

  const authenticate = async (c: AppContext): Promise<AuthenticatedActor> => {
    const bearer = bearerSessionToken(c);
    // The cookie is never consulted when a bearer token is offered, so a
    // request cannot be authenticated as one principal and CSRF-checked
    // against another.
    const actor = await options.authService.authenticate(
      bearer ?? getCookie(c, SESSION_COOKIE) ?? null,
    );
    c.set("actor", actor);
    return actor;
  };

  const phase3Read = async (c: AppContext, permission: string) => {
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(permission))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有查看该 Phase 3 资源的权限",
        403,
      );
    if (!options.phase3Service)
      throw new PlatformError("FEATURE_DISABLED", "Phase 3 服务尚未启用", 503);
    return { actor, service: options.phase3Service };
  };

  const phase3Mutation = async (c: AppContext, permission: string) => {
    const bearer = bearerSessionToken(c) !== null;
    if (!bearer) enforceBrowserMutationBoundary(c);
    const value = await phase3Read(c, permission);
    if (!bearer)
      options.authService.verifyCsrf(
        value.actor,
        c.req.header("x-csrf-token") ?? null,
      );
    return value;
  };

  const requirePhase3Permissions = (
    actor: AuthenticatedActor,
    permissions: readonly string[],
  ) => {
    const missing = permissions.find(
      (permission) => !actor.profile.permissions.includes(permission),
    );
    if (missing)
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有修改该 Phase 3 资源的权限",
        403,
        false,
        { permission: missing },
      );
  };

  const controllerRead = async (
    c: AppContext,
    permission: string | readonly string[],
  ): Promise<ControllerClient> => {
    const actor = await authenticate(c);
    const required = typeof permission === "string" ? [permission] : permission;
    if (!required.some((code) => actor.profile.permissions.includes(code)))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有查看该 Controller 资源的权限",
        403,
      );
    if (!options.controllerReadEnabled || !options.controllerClient)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "Controller 只读整合尚未启用",
        503,
        false,
        { feature: "controller.read" },
      );
    return options.controllerClient;
  };
  const controllerWrite = async (
    c: AppContext,
    permission: string,
  ): Promise<{ client: ControllerClient; actor: AuthenticatedActor }> => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(permission))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有执行该 Controller 操作的权限",
        403,
      );
    options.authService.verifyCsrf(actor, c.req.header("x-csrf-token") ?? null);
    if (
      !options.controllerWriteEnabled ||
      !options.controllerClient ||
      !options.operations.beginControllerMutation ||
      !options.operations.finishControllerMutation
    )
      throw new PlatformError(
        "FEATURE_DISABLED",
        "Controller 写入整合尚未启用",
        503,
        false,
        { feature: "controller.write" },
      );
    return { client: options.controllerClient, actor };
  };
  const performControllerMutation = async <T>(
    c: AppContext,
    permission: string,
    mutationType: string,
    targetType: string,
    targetId: string,
    requestBody: unknown,
    invoke: (
      client: ControllerClient,
      idempotencyKey: string,
      identity: { actor: string; correlationId: string },
    ) => Promise<T>,
  ): Promise<T> => {
    const { client, actor } = await controllerWrite(c, permission);
    const idempotencyKey = c.req.header("idempotency-key") ?? "";
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify({ mutationType, targetType, targetId, requestBody }),
      )
      .digest("hex");
    const requestEvidence = evidence(c);
    const ledger = {
      actorId: actor.user.id,
      actorLabel: actor.user.username,
      mutationType,
      idempotencyKey,
      requestHash,
      targetType,
      targetId,
      requestId: requestEvidence.requestId,
      correlationId: requestEvidence.correlationId,
      ipHash: requestEvidence.ipHash,
      userAgentSummary: requestEvidence.userAgentSummary,
    };
    const started = await options.operations.beginControllerMutation!(ledger);
    if (started.state === "conflict")
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        "该幂等键已用于不同请求",
        409,
      );
    if (started.state === "pending")
      throw new PlatformError(
        "LIFECYCLE_CONFLICT",
        "相同请求正在处理中",
        409,
        true,
      );
    if (started.state === "replay") {
      if (started.result === "succeeded") return started.response as T;
      throw new PlatformError(
        "CONTROLLER_OPERATION_FAILED",
        "该幂等请求先前已失败",
        409,
        false,
        started.errorCode ? { controllerCode: started.errorCode } : undefined,
      );
    }
    try {
      const response = await invoke(client, idempotencyKey, {
        actor: actor.user.id,
        correlationId: c.get("correlationId"),
      });
      await options.operations.finishControllerMutation!({
        ...ledger,
        result: "succeeded",
        response: response ?? {},
      });
      return response;
    } catch (error) {
      await options.operations.finishControllerMutation!({
        ...ledger,
        result: "failed",
        response: {},
        errorCode:
          error instanceof ControllerClientError
            ? error.controllerCode
            : "PLATFORM_MUTATION_FAILED",
      });
      throw error;
    }
  };
  const requireCurrentInstance = async (
    client: ControllerClient,
    id: string,
    expectedUpdatedAt: string,
  ) => {
    const current = await client.getInstance(id);
    if (current.updatedAt !== expectedUpdatedAt)
      throw new PlatformError(
        "LIFECYCLE_CONFLICT",
        "实例状态已变化，请刷新后重新确认",
        409,
        false,
        { currentUpdatedAt: current.updatedAt },
      );
    return current;
  };
  const instanceView = (
    instance: z.infer<typeof controllerInstanceSchema>,
  ) => ({
    ...instance,
    integration: {
      stf: "unavailable" as const,
      observedAt: instance.updatedAt,
      source: "controller" as const,
    },
  });

  app.openapi(livenessRoute, (c) => c.json({ status: "ok" }, 200));

  app.openapi(readinessRoute, async (c) => {
    let snapshot;
    try {
      snapshot = await options.operations.readiness();
    } catch {
      throw new PlatformError(
        "PLATFORM_NOT_READY",
        "Platform PostgreSQL 不可用",
        503,
        true,
      );
    }
    if (!snapshot.ready)
      throw new PlatformError(
        "PLATFORM_NOT_READY",
        "Platform schema 或必要种子未就绪",
        503,
        false,
        { ...snapshot },
      );
    const { ready: _ready, ...details } = snapshot;
    return c.json({ status: "ready", ...details }, 200);
  });

  app.openapi(metricsRoute, async (c) => {
    const operational = await options.operations
      .operationalMetrics()
      .catch(() => null);
    return c.text(metrics.render(operational), 200, {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
    });
  });

  app.openapi(loginRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const body = c.req.valid("json");
    const result = await options.authService.login(
      body.account,
      body.password,
      getCookie(c, SESSION_COOKIE) ?? null,
      evidence(c),
    );
    setCookie(c, SESSION_COOKIE, result.token, {
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      maxAge: Math.max(
        1,
        Math.floor(
          (Date.parse(result.context.session.absoluteExpiresAt) - Date.now()) /
            1000,
        ),
      ),
    });
    return c.json({ data: result.context, meta: meta(c) }, 200);
  });

  app.openapi(mobileLoginRoute, async (c) => {
    // The license gate runs inside, once the user is known: a sign-in from
    // the same phone replaces that phone's earlier token instead of taking
    // another slot.
    const pairing = options.mobilePairing;
    const result = await loginMobile(
      options.authService,
      c.req.valid("json"),
      evidence(c),
      {
        license: options.licenseService,
        releaseControlSessions: pairing
          ? (ids, ev) => pairing.releaseControlSessions(ids, ev)
          : undefined,
      },
    );
    return c.json(result, 200);
  });

  app.openapi(mobileLogoutRoute, async (c) => {
    const actor = await authenticate(c);
    // The body is optional (0.7 apps send none), so it is parsed here rather
    // than through the route validator.
    const raw = await c.req.text();
    let apiToken: string | undefined;
    if (raw.trim().length > 0) {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new PlatformError("VALIDATION_FAILED", "请求格式不正确", 400);
      }
      const parsed = mobileLogoutRequestSchema.safeParse(json);
      if (!parsed.success)
        throw new PlatformError("VALIDATION_FAILED", "请求格式不正确", 400);
      apiToken = parsed.data.apiToken;
    }
    await logoutMobile(options.authService, actor, evidence(c), apiToken);
    return c.body(null, 204);
  });

  app.openapi(apiTokenSessionRoute, async (c) => {
    // Deliberately no `enforceBrowserMutationBoundary`: the caller is a CLI or
    // a CI job with no Origin to offer, and it presents a bearer credential
    // rather than an ambient one.
    const token = bearerSessionToken(c);
    if (!token) throw new PlatformError("AUTH_REQUIRED", "缺少 API token", 401);
    const result = await options.authService.exchangeApiToken(
      token,
      evidence(c),
    );
    return c.json(
      {
        data: {
          sessionToken: result.token,
          expiresAt: result.context.session.absoluteExpiresAt,
          profile: result.context.profile,
        },
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(sessionRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      { data: await options.authService.refreshContext(actor), meta: meta(c) },
      200,
    );
  });

  app.openapi(logoutRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    await options.authService.logout(actor, evidence(c));
    deleteCookie(c, SESSION_COOKIE, {
      path: "/",
      secure: true,
    });
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(changePasswordRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    const body = c.req.valid("json");
    await options.authService.changePassword(
      actor,
      body.currentPassword,
      body.newPassword,
      evidence(c),
    );
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(profileRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json({ data: actor.profile, meta: meta(c) }, 200);
  });

  app.openapi(navigationRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      { data: { navigation: actor.navigation }, meta: meta(c) },
      200,
    );
  });

  app.openapi(permissionsRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      {
        data: { permissions: await options.authService.listPermissions(actor) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createPermissionRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    return c.json(
      {
        data: await options.authService.createPermission(
          actor,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(usersRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      {
        data: { users: await options.authService.listUsers(actor) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createUserRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    return c.json(
      {
        data: await options.authService.createUser(
          actor,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(resetPasswordRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    const temporaryPassword = await options.authService.resetUserPassword(
      actor,
      c.req.valid("param").id,
      c.req.valid("json").reason,
      evidence(c),
    );
    return c.json(
      {
        data: { temporaryPassword, passwordChangeRequired: true as const },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(disableUserRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    await options.authService.disableUser(
      actor,
      c.req.valid("param").id,
      c.req.valid("json").reason,
      evidence(c),
    );
    if (options.phase3Service)
      await options.phase3Service.disableUser(
        c.req.valid("param").id,
        evidence(c),
      );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(enableUserRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    await options.authService.enableUser(
      actor,
      c.req.valid("param").id,
      c.req.valid("json").reason,
      evidence(c),
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(deleteUserRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    await options.authService.deleteUser(
      actor,
      c.req.valid("param").id,
      c.req.valid("json").reason,
      evidence(c),
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(assignUserRolesRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    await options.authService.assignUserRoles(
      actor,
      c.req.valid("param").id,
      c.req.valid("json").roleIds,
      evidence(c),
    );
    if (options.phase3Service)
      await options.phase3Service.releaseUserControlSessions(
        c.req.valid("param").id,
        "authorization_changed",
        evidence(c),
      );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(rolesRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      {
        data: { roles: await options.authService.listRoles(actor) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createRoleRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    return c.json(
      {
        data: await options.authService.createRole(
          actor,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(updateRoleRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    return c.json(
      {
        data: await options.authService.updateRole(
          actor,
          c.req.valid("param").id,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(menusRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      {
        data: { menus: await options.authService.listMenus(actor) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createMenuRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    return c.json(
      {
        data: await options.authService.createMenu(
          actor,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(updateMenuRoute, async (c) => {
    enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    options.authService.verifyCsrf(
      actor,
      c.req.valid("header")["x-csrf-token"],
    );
    return c.json(
      {
        data: await options.authService.updateMenu(
          actor,
          c.req.valid("param").id,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(auditEventsRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      {
        data: { events: await options.authService.listAuditEvents(actor) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(loginEventsRoute, async (c) => {
    const actor = await authenticate(c);
    return c.json(
      {
        data: { events: await options.authService.listLoginEvents(actor) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(poolInstancesRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CLOUD_INSTANCE_LIST,
    );
    return c.json(
      {
        data: { instances: await service.listPool(actor, evidence(c)) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(groupsRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CLOUD_GROUP_LIST,
    );
    return c.json(
      {
        data: { groups: await service.listGroups(actor, evidence(c)) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(groupRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CLOUD_GROUP_VIEW,
    );
    return c.json(
      {
        data: await service.getGroup(
          actor,
          c.req.valid("param").id,
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createGroupRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CLOUD_GROUP_CREATE,
    );
    requirePhase3Permissions(actor, [
      PERMISSIONS.CLOUD_GROUP_MANAGE_DEVICES,
      PERMISSIONS.CLOUD_GROUP_MANAGE_MEMBERS,
      PERMISSIONS.CLOUD_GROUP_MANAGE_SCHEDULE,
    ]);
    return c.json(
      {
        data: await service.createGroup(
          actor,
          c.req.valid("json"),
          c.req.valid("header")["idempotency-key"],
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(updateGroupRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CLOUD_GROUP_UPDATE,
    );
    requirePhase3Permissions(actor, [
      PERMISSIONS.CLOUD_GROUP_MANAGE_DEVICES,
      PERMISSIONS.CLOUD_GROUP_MANAGE_MEMBERS,
      PERMISSIONS.CLOUD_GROUP_MANAGE_SCHEDULE,
    ]);
    return c.json(
      {
        data: await service.updateGroup(
          actor,
          c.req.valid("param").id,
          c.req.valid("json"),
          c.req.valid("header")["if-match"],
          c.req.valid("header")["idempotency-key"],
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(deleteGroupRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CLOUD_GROUP_DELETE,
    );
    const { id } = c.req.valid("param");
    if (c.req.valid("json").confirm !== id)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "危险操作确认必须精确输入分组 ID",
        400,
      );
    await service.deleteGroup(
      actor,
      id,
      c.req.valid("header")["idempotency-key"],
      evidence(c),
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(bookingsRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CLOUD_BOOKING_LIST,
    );
    return c.json(
      {
        data: { bookings: await service.listBookings(actor, evidence(c)) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createBookingRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CLOUD_BOOKING_CREATE,
    );
    requirePhase3Permissions(actor, [
      PERMISSIONS.CLOUD_GROUP_MANAGE_DEVICES,
      PERMISSIONS.CLOUD_GROUP_MANAGE_MEMBERS,
    ]);
    return c.json(
      {
        data: await service.createBooking(
          actor,
          c.req.valid("json"),
          c.req.valid("header")["idempotency-key"],
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(updateBookingRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CLOUD_BOOKING_UPDATE,
    );
    requirePhase3Permissions(actor, [
      PERMISSIONS.CLOUD_GROUP_MANAGE_DEVICES,
      PERMISSIONS.CLOUD_GROUP_MANAGE_MEMBERS,
    ]);
    return c.json(
      {
        data: await service.updateBooking(
          actor,
          c.req.valid("param").id,
          c.req.valid("json"),
          c.req.valid("header")["if-match"],
          c.req.valid("header")["idempotency-key"],
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(deleteBookingRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CLOUD_BOOKING_DELETE,
    );
    const { id } = c.req.valid("param");
    if (c.req.valid("json").confirm !== id)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "危险操作确认必须精确输入预约 ID",
        400,
      );
    await service.deleteBooking(
      actor,
      id,
      c.req.valid("header")["idempotency-key"],
      evidence(c),
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(controlSessionsRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CONTROL_SESSION_LIST,
    );
    return c.json(
      {
        data: { sessions: await service.listControlSessions(actor) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createControlSessionRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_SESSION_OPEN,
    );
    options.licenseService?.assertCanOpenControlSession();
    const input = c.req.valid("json");
    return c.json(
      {
        data: await service.acquireControl(
          actor,
          input.instanceId,
          c.req.valid("header")["idempotency-key"],
          evidence(c),
          input.onAutomationJob,
        ),
        meta: meta(c),
      },
      201,
    );
  });

  const requireAutomation = async (
    c: AppContext,
    permission: string,
    mutating: boolean,
  ) => {
    const bearer = bearerSessionToken(c) !== null;
    if (mutating && !bearer) enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(permission))
      throw new PlatformError("PERMISSION_DENIED", "没有该自动化作业权限", 403);
    options.licenseService?.assertFeature("automation");
    if (mutating && !bearer)
      options.authService.verifyCsrf(
        actor,
        c.req.header("x-csrf-token") ?? null,
      );
    if (!options.automationEngine)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化作业引擎尚未启用",
        503,
        false,
        { feature: "automation.engine" },
      );
    return { actor, engine: options.automationEngine };
  };

  const jobMutationActor = (c: AppContext, actor: AuthenticatedActor) => ({
    actorLabel: actor.user.username,
    actorType:
      actor.storedSession.scopes === null
        ? ("user" as const)
        : ("api_token" as const),
    correlationId: c.get("correlationId"),
  });

  const requireScripts = async (
    c: AppContext,
    permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS],
    mutating: boolean,
  ) => {
    const bearer = bearerSessionToken(c) !== null;
    if (mutating && !bearer) enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(permission))
      throw new PlatformError("PERMISSION_DENIED", "没有该自动化脚本权限", 403);
    options.licenseService?.assertFeature("automation");
    if (mutating && !bearer)
      options.authService.verifyCsrf(
        actor,
        c.req.header("x-csrf-token") ?? null,
      );
    if (!options.scriptRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化脚本尚未启用",
        503,
        false,
        { feature: "automation.scripts" },
      );
    return { actor, scripts: options.scriptRegistry };
  };

  const requireSchedules = async (
    c: AppContext,
    permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS],
    mutating: boolean,
  ) => {
    const bearer = bearerSessionToken(c) !== null;
    if (mutating && !bearer) enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(permission))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有管理定时计划的权限",
        403,
      );
    options.licenseService?.assertFeature("automation");
    if (mutating && !bearer)
      options.authService.verifyCsrf(
        actor,
        c.req.header("x-csrf-token") ?? null,
      );
    if (!options.scheduleRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化计划尚未启用",
        503,
        false,
        { feature: "automation.schedules" },
      );
    return { actor, schedules: options.scheduleRegistry };
  };

  const requireWebhooks = async (c: AppContext, mutating: boolean) => {
    const bearer = bearerSessionToken(c) !== null;
    if (mutating && !bearer) enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    if (
      !actor.profile.permissions.includes(PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE)
    )
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有管理作业回调的权限",
        403,
      );
    options.licenseService?.assertFeature("automation");
    if (mutating && !bearer)
      options.authService.verifyCsrf(
        actor,
        c.req.header("x-csrf-token") ?? null,
      );
    if (!options.webhookRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "作业回调尚未启用",
        503,
        false,
        { feature: "automation.webhooks" },
      );
    return { actor, webhooks: options.webhookRegistry };
  };

  const requireContents = async (c: AppContext, mutating: boolean) => {
    const bearer = bearerSessionToken(c) !== null;
    if (mutating && !bearer) enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(PERMISSIONS.AUTOMATION_JOB_RUN))
      throw new PlatformError("PERMISSION_DENIED", "没有提交作业的权限", 403);
    options.licenseService?.assertFeature("automation");
    if (mutating && !bearer)
      options.authService.verifyCsrf(
        actor,
        c.req.header("x-csrf-token") ?? null,
      );
    if (!options.automationContents)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化内容尚未启用",
        503,
        false,
        { feature: "automation.contents" },
      );
    return { actor, contents: options.automationContents };
  };

  const requireModelConfigs = async (c: AppContext, mutating: boolean) => {
    const bearer = bearerSessionToken(c) !== null;
    if (mutating && !bearer) enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(PERMISSIONS.AGENT_MODEL_MANAGE))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有管理 Agent 模型的权限",
        403,
      );
    options.licenseService?.assertFeature("agent");
    if (mutating && !bearer)
      options.authService.verifyCsrf(
        actor,
        c.req.header("x-csrf-token") ?? null,
      );
    if (!options.modelConfigRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "Agent 模型配置尚未启用",
        503,
        false,
        { feature: "agent.model-configs" },
      );
    return { actor, models: options.modelConfigRegistry };
  };

  const requireAgentRuns = async (c: AppContext, mutating: boolean) => {
    const bearer = bearerSessionToken(c) !== null;
    if (mutating && !bearer) enforceBrowserMutationBoundary(c);
    const actor = await authenticate(c);
    const allowed = mutating
      ? actor.profile.permissions.includes(PERMISSIONS.AGENT_RUN)
      : actor.profile.permissions.includes(PERMISSIONS.AGENT_RUN) ||
        actor.profile.permissions.includes(PERMISSIONS.AGENT_RUN_VIEW);
    if (!allowed)
      throw new PlatformError(
        "PERMISSION_DENIED",
        mutating ? "没有发起 Agent 任务的权限" : "没有查看 Agent 任务的权限",
        403,
      );
    options.licenseService?.assertFeature("agent");
    if (mutating && !bearer)
      options.authService.verifyCsrf(
        actor,
        c.req.header("x-csrf-token") ?? null,
      );
    if (!options.agentRunRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "Agent 任务尚未启用",
        503,
        false,
        { feature: "agent.runs" },
      );
    return { actor, runs: options.agentRunRegistry };
  };

  const requireArtifacts = async (
    c: AppContext,
    permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS],
  ) => {
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(permission))
      throw new PlatformError("PERMISSION_DENIED", "没有下载产物的权限", 403);
    options.licenseService?.assertFeature("automation");
    if (!options.artifactRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化产物尚未启用",
        503,
        false,
        { feature: "automation.artifacts" },
      );
    return { actor, artifacts: options.artifactRegistry };
  };

  // The engine only knows a script job's id and version; the name the list
  // shows comes from the registry at read time (null once deleted).
  const withScriptNames = async <
    T extends { script: { id: string; name: string | null } | null },
  >(
    jobs: T[],
  ): Promise<T[]> => {
    const ids = jobs.flatMap((job) => (job.script ? [job.script.id] : []));
    if (ids.length === 0 || !options.scriptRegistry) return jobs;
    const names = await options.scriptRegistry.names(ids);
    return jobs.map((job) =>
      job.script
        ? {
            ...job,
            script: { ...job.script, name: names.get(job.script.id) ?? null },
          }
        : job,
    );
  };

  app.openapi(listAutomationJobsRoute, async (c) => {
    const { engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_VIEW,
      false,
    );
    return c.json(
      {
        data: { jobs: await withScriptNames(await engine.listJobs()) },
        meta: meta(c),
      },
      200,
    );
  });

  // Stale gated capabilities are reprobed as the submitting user, the same
  // reprobe the workspace does on open (T8-fix-3), so a job from the SDK or
  // CI is not refused because nobody opened the device in five minutes.
  const reprobeStaleFor =
    (actor: AuthenticatedActor, requestEvidence: RequestEvidence) =>
    async (instanceIds: string[]) => {
      if (!options.phase3Service) return;
      await options.phase3Service.reprobeInstanceCapabilities(
        actor,
        instanceIds,
        requestEvidence,
      );
    };

  app.openapi(createAutomationJobRoute, async (c) => {
    const { actor, engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_RUN,
      true,
    );
    const body = c.req.valid("json");
    const job = await engine.createJob({
      actorUserId: actor.user.id,
      ownerUserId: actor.user.id,
      actorLabel: actor.user.username,
      actorType: jobMutationActor(c, actor).actorType,
      correlationId: c.get("correlationId"),
      actorPermissions: actor.profile.permissions,
      instanceIds: body.instanceIds,
      action: body.action,
      includeUnknown: body.includeUnknown,
      idempotencyKey: c.req.valid("header")["idempotency-key"],
      reprobeStale: reprobeStaleFor(actor, evidence(c)),
    });
    return c.json({ data: await engine.getJob(job.id), meta: meta(c) }, 201);
  });

  app.openapi(automationDryRunRoute, async (c) => {
    const { actor, engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_RUN,
      true,
    );
    const body = c.req.valid("json");
    return c.json(
      {
        data: await engine.dryRun({
          ...body,
          actorUserId: actor.user.id,
          reprobeStale: reprobeStaleFor(actor, evidence(c)),
        }),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(retryFailedAutomationJobRoute, async (c) => {
    const { actor, engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_RUN,
      true,
    );
    const job = await engine.retryFailed(
      c.req.valid("param").id,
      actor.user.id,
      jobMutationActor(c, actor),
    );
    return c.json({ data: await engine.getJob(job.id), meta: meta(c) }, 200);
  });

  app.openapi(automationJobRoute, async (c) => {
    const { engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_VIEW,
      false,
    );
    const [job] = await withScriptNames([
      await engine.getJob(c.req.valid("param").id),
    ]);
    return c.json({ data: job, meta: meta(c) }, 200);
  });

  app.openapi(listAutomationJobArtifactsRoute, async (c) => {
    const { engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_VIEW,
      false,
    );
    if (!options.artifactRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化产物尚未启用",
        503,
        false,
        { feature: "automation.artifacts" },
      );
    const jobId = c.req.valid("param").id;
    await engine.getJob(jobId);
    return c.json(
      {
        data: { artifacts: await options.artifactRegistry.list(jobId) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(automationArtifactContentRoute, async (c) => {
    const { actor, artifacts } = await requireArtifacts(
      c,
      PERMISSIONS.AUTOMATION_ARTIFACT_DOWNLOAD,
    );
    const content = await artifacts.getContent(
      c.req.valid("param").id,
      actor.profile.permissions,
    );
    return c.body(new Uint8Array(content.bytes), 200, {
      "Content-Type": content.contentType,
      "Content-Disposition": `attachment; filename="${content.fileName}"`,
    });
  });

  app.openapi(cancelAutomationJobRoute, async (c) => {
    const { actor, engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_CANCEL,
      true,
    );
    await engine.cancelJob(
      c.req.valid("param").id,
      actor.user.id,
      jobMutationActor(c, actor),
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(listAutomationScriptsRoute, async (c) => {
    const { scripts } = await requireScripts(
      c,
      PERMISSIONS.AUTOMATION_SCRIPT_LIST,
      false,
    );
    return c.json(
      { data: { scripts: await scripts.list() }, meta: meta(c) },
      200,
    );
  });

  app.openapi(createAutomationScriptRoute, async (c) => {
    const { actor, scripts } = await requireScripts(
      c,
      PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
      true,
    );
    const created = await scripts.create({
      actorUserId: actor.user.id,
      ownerUserId: actor.user.id,
      actorPermissions: actor.profile.permissions,
      definition: c.req.valid("json").definition,
      audit: {
        actorLabel: actor.user.username,
        correlationId: c.get("correlationId"),
      },
    });
    return c.json({ data: created, meta: meta(c) }, 201);
  });

  app.openapi(automationScriptRoute, async (c) => {
    const { scripts } = await requireScripts(
      c,
      PERMISSIONS.AUTOMATION_SCRIPT_VIEW,
      false,
    );
    return c.json(
      { data: await scripts.get(c.req.valid("param").id), meta: meta(c) },
      200,
    );
  });

  app.openapi(createAutomationScriptVersionRoute, async (c) => {
    const { actor, scripts } = await requireScripts(
      c,
      PERMISSIONS.AUTOMATION_SCRIPT_UPDATE,
      true,
    );
    const updated = await scripts.addVersion({
      scriptId: c.req.valid("param").id,
      actorUserId: actor.user.id,
      actorPermissions: actor.profile.permissions,
      definition: c.req.valid("json").definition,
      audit: {
        actorLabel: actor.user.username,
        correlationId: c.get("correlationId"),
      },
    });
    return c.json({ data: updated, meta: meta(c) }, 201);
  });

  app.openapi(deleteAutomationScriptRoute, async (c) => {
    const { actor, scripts } = await requireScripts(
      c,
      PERMISSIONS.AUTOMATION_SCRIPT_DELETE,
      true,
    );
    const scriptId = c.req.valid("param").id;
    // A deleted script under an active schedule would fail at every fire.
    const active = options.scheduleRegistry
      ? await options.scheduleRegistry.activeForScript(scriptId)
      : [];
    if (active.length > 0)
      throw new PlatformError(
        "VALIDATION_FAILED",
        `脚本仍被 ${active.length} 个启用中的计划使用，先删除这些计划`,
        409,
        false,
        { scheduleIds: active.map((schedule) => schedule.id) },
      );
    await scripts.delete({
      scriptId,
      actorUserId: actor.user.id,
      actorPermissions: actor.profile.permissions,
      audit: {
        actorLabel: actor.user.username,
        correlationId: c.get("correlationId"),
      },
    });
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(publishAutomationScriptRoute, async (c) => {
    const { actor, scripts } = await requireScripts(
      c,
      PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
      true,
    );
    const published = await scripts.publish({
      scriptId: c.req.valid("param").id,
      version: c.req.valid("json").version,
      actorUserId: actor.user.id,
      actorPermissions: actor.profile.permissions,
      audit: {
        actorLabel: actor.user.username,
        correlationId: c.get("correlationId"),
      },
    });
    return c.json({ data: published, meta: meta(c) }, 200);
  });

  app.openapi(runAutomationScriptRoute, async (c) => {
    const { actor, engine } = await requireAutomation(
      c,
      PERMISSIONS.AUTOMATION_JOB_RUN,
      true,
    );
    if (!options.scriptRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化脚本尚未启用",
        503,
        false,
        { feature: "automation.scripts" },
      );
    const scriptId = c.req.valid("param").id;
    const published = await options.scriptRegistry.publishedVersion(scriptId);
    const job = await engine.createScriptJob({
      actorUserId: actor.user.id,
      ownerUserId: actor.user.id,
      actorLabel: actor.user.username,
      actorType: jobMutationActor(c, actor).actorType,
      correlationId: c.get("correlationId"),
      actorPermissions: actor.profile.permissions,
      instanceIds: c.req.valid("json").instanceIds,
      action: {
        type: "script.run",
        scriptId,
        version: published.version,
        definition: published.definition,
      },
      idempotencyKey: c.req.valid("header")["idempotency-key"],
    });
    return c.json({ data: await engine.getJob(job.id), meta: meta(c) }, 201);
  });

  app.openapi(listAutomationSchedulesRoute, async (c) => {
    const { schedules } = await requireSchedules(
      c,
      PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE,
      false,
    );
    return c.json(
      { data: { schedules: await schedules.list() }, meta: meta(c) },
      200,
    );
  });

  app.openapi(createAutomationScheduleRoute, async (c) => {
    const { actor, schedules } = await requireSchedules(
      c,
      PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE,
      true,
    );
    const body = c.req.valid("json");
    const created = await schedules.create({
      actorUserId: actor.user.id,
      actorPermissions: actor.profile.permissions,
      scriptId: body.scriptId,
      version: body.version,
      trigger: body.trigger,
      cron: body.cron,
      timeZone: body.timeZone,
      instanceIds: body.instanceIds,
      audit: {
        actorLabel: actor.user.username,
        correlationId: c.get("correlationId"),
      },
    });
    return c.json({ data: created, meta: meta(c) }, 201);
  });

  app.openapi(automationScheduleRoute, async (c) => {
    const { schedules } = await requireSchedules(
      c,
      PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE,
      false,
    );
    return c.json(
      { data: await schedules.get(c.req.valid("param").id), meta: meta(c) },
      200,
    );
  });

  app.openapi(deleteAutomationScheduleRoute, async (c) => {
    const { actor, schedules } = await requireSchedules(
      c,
      PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE,
      true,
    );
    await schedules.delete(c.req.valid("param").id, actor.profile.permissions, {
      actorUserId: actor.user.id,
      audit: {
        actorLabel: actor.user.username,
        correlationId: c.get("correlationId"),
      },
    });
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(listAutomationWebhooksRoute, async (c) => {
    const { actor, webhooks } = await requireWebhooks(c, false);
    return c.json(
      {
        data: { webhooks: await webhooks.list(actor.profile.permissions) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(uploadAutomationContentRoute, async (c) => {
    const { actor, contents } = await requireContents(c, true);
    const { kind } = c.req.valid("query");
    const body = c.req.raw.body;
    if (!body) throw new PlatformError("UPLOAD_INVALID", "上传内容为空", 400);
    let fileName = kind === "apk" ? "upload.apk" : "upload.bin";
    const header = c.req.header("x-file-name");
    if (header) {
      try {
        fileName = decodeURIComponent(header);
      } catch {
        throw new PlatformError("UPLOAD_INVALID", "x-file-name 编码无效", 400);
      }
    }
    const declared = Number(c.req.header("content-length"));
    const created = await contents.upload({
      ownerUserId: actor.user.id,
      kind,
      fileName,
      source: Readable.fromWeb(body as never),
      declaredBytes: Number.isFinite(declared) ? declared : undefined,
    });
    await options.jobAudit?.record({
      actorType: actor.storedSession.scopes?.length ? "api_token" : "user",
      actorId: actor.user.id,
      actorLabel: actor.user.username,
      action: "automation.content.uploaded",
      targetType: "automation_content",
      targetId: created.id,
      result: "succeeded",
      correlationId: c.get("correlationId"),
      metadata: {
        kind: created.kind,
        fileName: created.fileName,
        sizeBytes: created.sizeBytes,
        sha256: created.sha256,
      },
      source: "api",
    });
    return c.json({ data: created, meta: meta(c) }, 201);
  });

  app.openapi(listAutomationContentsRoute, async (c) => {
    const { actor, contents } = await requireContents(c, false);
    return c.json(
      {
        data: { contents: await contents.list(actor.user.id) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(deleteAutomationContentRoute, async (c) => {
    const { actor, contents } = await requireContents(c, true);
    const deleted = await contents.delete(
      c.req.valid("param").id,
      actor.user.id,
    );
    await options.jobAudit?.record({
      actorType: actor.storedSession.scopes?.length ? "api_token" : "user",
      actorId: actor.user.id,
      actorLabel: actor.user.username,
      action: "automation.content.deleted",
      targetType: "automation_content",
      targetId: deleted.id,
      result: "succeeded",
      correlationId: c.get("correlationId"),
      metadata: { fileName: deleted.fileName },
      source: "api",
    });
    return c.json({ data: deleted, meta: meta(c) }, 200);
  });

  app.openapi(createAutomationWebhookRoute, async (c) => {
    const { actor, webhooks } = await requireWebhooks(c, true);
    const body = c.req.valid("json");
    const created = await webhooks.create({
      actorUserId: actor.user.id,
      actorLabel: actor.user.username,
      actorPermissions: actor.profile.permissions,
      correlationId: c.get("correlationId"),
      url: body.url,
      events: body.events,
    });
    return c.json({ data: created, meta: meta(c) }, 201);
  });

  app.openapi(automationWebhookRoute, async (c) => {
    const { actor, webhooks } = await requireWebhooks(c, false);
    return c.json(
      {
        data: await webhooks.get(
          c.req.valid("param").id,
          actor.profile.permissions,
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(deleteAutomationWebhookRoute, async (c) => {
    const { actor, webhooks } = await requireWebhooks(c, true);
    await webhooks.delete(c.req.valid("param").id, actor.profile.permissions, {
      actorUserId: actor.user.id,
      audit: {
        actorLabel: actor.user.username,
        correlationId: c.get("correlationId"),
      },
    });
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  // Starting a run needs a modelConfigId, but listing configs is
  // agent:model:manage (endpoint, key mask). Whoever may run gets names only.
  app.openapi(listAgentModelChoicesRoute, async (c) => {
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(PERMISSIONS.AGENT_RUN))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有发起 Agent 任务的权限",
        403,
      );
    options.licenseService?.assertFeature("agent");
    if (!options.modelConfigRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "Agent 模型配置尚未启用",
        503,
        false,
        { feature: "agent.model-configs" },
      );
    return c.json(
      {
        data: { models: await options.modelConfigRegistry.choices() },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(listAgentModelConfigsRoute, async (c) => {
    const { actor, models } = await requireModelConfigs(c, false);
    return c.json(
      {
        data: { configs: await models.list(actor.profile.permissions) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createAgentModelConfigRoute, async (c) => {
    const { actor, models } = await requireModelConfigs(c, true);
    const body = c.req.valid("json");
    const created = await models.create({
      actorUserId: actor.user.id,
      actorLabel: actor.user.username,
      actorPermissions: actor.profile.permissions,
      correlationId: c.get("correlationId"),
      name: body.name,
      provider: body.provider,
      modelId: body.modelId,
      endpoint: body.endpoint,
      apiKey: body.apiKey,
    });
    return c.json({ data: created, meta: meta(c) }, 201);
  });

  app.openapi(agentModelConfigRoute, async (c) => {
    const { actor, models } = await requireModelConfigs(c, false);
    return c.json(
      {
        data: await models.get(
          c.req.valid("param").id,
          actor.profile.permissions,
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(updateAgentModelConfigRoute, async (c) => {
    const { actor, models } = await requireModelConfigs(c, true);
    const body = c.req.valid("json");
    const updated = await models.update({
      id: c.req.valid("param").id,
      actorUserId: actor.user.id,
      actorLabel: actor.user.username,
      actorPermissions: actor.profile.permissions,
      correlationId: c.get("correlationId"),
      name: body.name,
      provider: body.provider,
      modelId: body.modelId,
      endpoint: body.endpoint,
      apiKey: body.apiKey,
    });
    return c.json({ data: updated, meta: meta(c) }, 200);
  });

  app.openapi(deleteAgentModelConfigRoute, async (c) => {
    const { actor, models } = await requireModelConfigs(c, true);
    await models.delete({
      id: c.req.valid("param").id,
      actorUserId: actor.user.id,
      actorLabel: actor.user.username,
      actorPermissions: actor.profile.permissions,
      correlationId: c.get("correlationId"),
    });
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(listAgentRunsRoute, async (c) => {
    const { actor, runs } = await requireAgentRuns(c, false);
    return c.json(
      {
        data: { runs: await runs.list(actor.profile.permissions) },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(createAgentRunRoute, async (c) => {
    const { actor, runs } = await requireAgentRuns(c, true);
    const created = await runs.create({
      actorUserId: actor.user.id,
      actorLabel: actor.user.username,
      actorPermissions: actor.profile.permissions,
      correlationId: c.get("correlationId"),
      request: c.req.valid("json"),
    });
    return c.json({ data: created, meta: meta(c) }, 201);
  });

  app.openapi(agentRunRoute, async (c) => {
    const { actor, runs } = await requireAgentRuns(c, false);
    return c.json(
      {
        data: await runs.get(
          c.req.valid("param").id,
          actor.profile.permissions,
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(cancelAgentRunRoute, async (c) => {
    const { actor, runs } = await requireAgentRuns(c, true);
    return c.json(
      {
        data: await runs.cancel({
          id: c.req.valid("param").id,
          actorUserId: actor.user.id,
          actorLabel: actor.user.username,
          actorPermissions: actor.profile.permissions,
          correlationId: c.get("correlationId"),
        }),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(takeoverAgentRunRoute, async (c) => {
    const { actor, runs } = await requireAgentRuns(c, true);
    const phase3 = options.phase3Service;
    return c.json(
      {
        data: await runs.takeover({
          id: c.req.valid("param").id,
          actorUserId: actor.user.id,
          actorLabel: actor.user.username,
          actorPermissions: actor.profile.permissions,
          correlationId: c.get("correlationId"),
          acquire: phase3
            ? async (instanceId) => {
                if (
                  !actor.profile.permissions.includes(
                    PERMISSIONS.CONTROL_SESSION_OPEN,
                  )
                )
                  throw new PlatformError(
                    "PERMISSION_DENIED",
                    "没有取得控制的权限",
                    403,
                  );
                await phase3.acquireControl(
                  actor,
                  instanceId,
                  randomUUID(),
                  evidence(c),
                  "wait",
                );
              }
            : undefined,
        }),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(materializeAgentRunRoute, async (c) => {
    const { actor, runs } = await requireAgentRuns(c, true);
    return c.json(
      {
        data: await runs.materialize({
          id: c.req.valid("param").id,
          actorUserId: actor.user.id,
          actorLabel: actor.user.username,
          actorPermissions: actor.profile.permissions,
          correlationId: c.get("correlationId"),
        }),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(instanceReadyRunRoute, async (c) => {
    const actor = await authenticate(c);
    if (!actor.profile.permissions.includes(PERMISSIONS.AUTOMATION_JOB_VIEW))
      throw new PlatformError("PERMISSION_DENIED", "没有该自动化作业权限", 403);
    if (!options.scheduleRegistry)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "自动化计划尚未启用",
        503,
        false,
        { feature: "automation.schedules" },
      );
    return c.json(
      {
        data: {
          run: await options.scheduleRegistry.getInstanceReadyRun(
            c.req.valid("param").instanceId,
          ),
        },
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(heartbeatControlSessionRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_SESSION_OPEN,
    );
    await service.heartbeat(actor, c.req.valid("param").id);
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(ticketControlSessionRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_SESSION_OPEN,
    );
    const capabilities = c.req.valid("json").capabilities;
    if (
      capabilities.some(
        (capability: string) =>
          capability !== "screen" &&
          capability !== "input" &&
          capability !== "keyboard-rotation" &&
          capability !== "navigation",
      )
    )
      options.licenseService?.assertFeature("mobile.tools");
    return c.json(
      {
        data: await service.issueTicket(
          actor,
          c.req.valid("param").id,
          c.req.valid("json").capabilities,
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(workspaceControlSessionRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CONTROL_SESSION_OPEN,
    );
    return c.json(
      {
        data: await service.getWorkspace(actor, c.req.valid("param").id),
        meta: meta(c),
      },
      200,
    );
  });
  app.openapi(reprobeControlSessionRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_INFO_VIEW,
    );
    return c.json(
      {
        data: await service.reprobeCapabilities(
          actor,
          c.req.valid("param").id,
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(openRemoteAdbRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    );
    return c.json(
      {
        data: await service.openRemoteAdb(
          actor,
          c.req.valid("param").id,
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(readRemoteAdbRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    );
    return c.json(
      {
        data: await service.readRemoteAdb(
          actor,
          c.req.valid("param").id,
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(listRemoteAdbRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    );
    return c.json(
      { data: await service.listRemoteAdb(actor, evidence(c)), meta: meta(c) },
      200,
    );
  });

  app.openapi(setRemoteAdbPermanentRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    );
    return c.json(
      {
        data: await service.setRemoteAdbPermanent(
          actor,
          c.req.valid("param").id,
          c.req.valid("json").permanent,
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(closeRemoteAdbRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_REMOTE_ADB_REVOKE,
    );
    await service.closeRemoteAdb(actor, c.req.valid("param").id, evidence(c));
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(readSystemSettingsRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.SYSTEM_SETTING_LIST,
    );
    return c.json(
      { data: await service.readSystemSettings(actor), meta: meta(c) },
      200,
    );
  });

  app.openapi(writeSystemSettingsRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.SYSTEM_SETTING_UPDATE,
    );
    return c.json(
      {
        data: await service.writeSystemSettings(
          actor,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(releaseControlSessionRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_SESSION_RELEASE_OWN,
    );
    await service.releaseControl(
      actor,
      c.req.valid("param").id,
      false,
      evidence(c),
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(forceReleaseControlSessionRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.CONTROL_SESSION_RELEASE_ANY,
    );
    const { id } = c.req.valid("param");
    if (c.req.valid("json").confirm !== id)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "危险操作确认必须精确输入会话 ID",
        400,
      );
    await service.releaseControl(actor, id, true, evidence(c));
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(adbKeysRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.SYSTEM_ADB_KEY_LIST,
    );
    return c.json(
      { data: { keys: await service.listAdbPublicKeys(actor) }, meta: meta(c) },
      200,
    );
  });

  // Deleting is managing your own keys, the same right as adding one; a
  // separate permission code would only need granting to the same roles.
  app.openapi(deleteAdbKeyRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.SYSTEM_ADB_KEY_CREATE,
    );
    await service.deleteAdbPublicKey(
      actor,
      c.req.valid("param").id,
      evidence(c),
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.openapi(createAdbKeyRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.SYSTEM_ADB_KEY_CREATE,
    );
    return c.json(
      {
        data: await service.addAdbPublicKey(
          actor,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });

  app.openapi(apiTokensRoute, async (c) => {
    const { actor, service } = await phase3Read(
      c,
      PERMISSIONS.SYSTEM_API_TOKEN_LIST,
    );
    return c.json(
      { data: { tokens: await service.listApiTokens(actor) }, meta: meta(c) },
      200,
    );
  });
  app.openapi(createApiTokenRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.SYSTEM_API_TOKEN_CREATE,
    );
    return c.json(
      {
        data: await service.createApiToken(
          actor,
          c.req.valid("json"),
          evidence(c),
        ),
        meta: meta(c),
      },
      201,
    );
  });
  app.openapi(revokeApiTokenRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.SYSTEM_API_TOKEN_REVOKE,
    );
    await service.revokeApiToken(actor, c.req.valid("param").id, evidence(c));
    return c.json({ data: {}, meta: meta(c) }, 200);
  });
  app.openapi(preferencesRoute, async (c) => {
    const { actor, service } = await phase3Read(c, PERMISSIONS.DASHBOARD_VIEW);
    return c.json(
      {
        data: preferenceSchema.parse(await service.getPreferences(actor)),
        meta: meta(c),
      },
      200,
    );
  });
  app.openapi(updatePreferencesRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.DASHBOARD_VIEW,
    );
    return c.json(
      {
        data: preferenceSchema.parse(
          await service.setPreferences(actor, c.req.valid("json"), evidence(c)),
        ),
        meta: meta(c),
      },
      200,
    );
  });
  app.openapi(announcementRoute, async (c) => {
    const { service } = await phase3Read(c, PERMISSIONS.DASHBOARD_VIEW);
    return c.json(
      {
        data: announcementSchema.parse(await service.getAnnouncement()),
        meta: meta(c),
      },
      200,
    );
  });
  app.openapi(updateAnnouncementRoute, async (c) => {
    const { actor, service } = await phase3Mutation(
      c,
      PERMISSIONS.SYSTEM_SETTING_UPDATE,
    );
    return c.json(
      {
        data: announcementSchema.parse(
          await service.setAnnouncement(
            actor,
            c.req.valid("json"),
            evidence(c),
          ),
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.openapi(controllerDashboardRoute, async (c) =>
    c.json(
      {
        data: await (
          await controllerRead(c, PERMISSIONS.DASHBOARD_VIEW)
        ).getDashboard(),
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerInstancesRoute, async (c) =>
    c.json(
      {
        data: {
          instances: (
            await (
              await controllerRead(c, PERMISSIONS.CLOUD_INSTANCE_LIST)
            ).listInstances()
          ).map(instanceView),
        },
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerInstanceRoute, async (c) =>
    c.json(
      {
        data: instanceView(
          await (
            await controllerRead(c, PERMISSIONS.CLOUD_INSTANCE_VIEW)
          ).getInstance(c.req.valid("param").id),
        ),
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerCatalogRoute, async (c) => {
    const client = await controllerRead(c, [
      PERMISSIONS.CATALOG_IMAGE_LIST,
      PERMISSIONS.CATALOG_SPEC_LIST,
      PERMISSIONS.CATALOG_NETWORK_LIST,
      PERMISSIONS.CATALOG_DEVICE_LIST,
    ]);
    const catalog = await client.getCatalog();
    const permissions = c.get("actor").profile.permissions;
    return c.json(
      {
        data: {
          images: permissions.includes(PERMISSIONS.CATALOG_IMAGE_LIST)
            ? catalog.images
            : [],
          resourceProfiles: permissions.includes(PERMISSIONS.CATALOG_SPEC_LIST)
            ? catalog.resourceProfiles
            : [],
          proxyProfiles: permissions.includes(PERMISSIONS.CATALOG_NETWORK_LIST)
            ? catalog.proxyProfiles
            : [],
          deviceProfiles: permissions.includes(PERMISSIONS.CATALOG_DEVICE_LIST)
            ? catalog.deviceProfiles
            : [],
        },
        meta: meta(c),
      },
      200,
    );
  });
  app.openapi(controllerImageCandidatesRoute, async (c) =>
    c.json(
      {
        data: {
          candidates: await (
            await controllerRead(c, PERMISSIONS.CATALOG_IMAGE_LIST)
          ).listImageCandidates(),
        },
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerRedroidImagesRoute, async (c) =>
    c.json(
      {
        data: {
          images: await (
            await controllerRead(c, PERMISSIONS.CATALOG_IMAGE_LIST)
          ).listRedroidImages(),
        },
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerImageBuildsRoute, async (c) =>
    c.json(
      {
        data: await (
          await controllerRead(c, PERMISSIONS.CATALOG_IMAGE_LIST)
        ).listImageBuilds(),
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerGmsPayloadsRoute, async (c) =>
    c.json(
      {
        data: await (
          await controllerRead(c, PERMISSIONS.CATALOG_IMAGE_LIST)
        ).listGmsPayloads(c.req.valid("query")),
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerOperationsRoute, async (c) => {
    const query = c.req.valid("query");
    const { limit, offset } = toOffsetPage(query);
    const result = fromOperationPage(
      await (
        await controllerRead(c, PERMISSIONS.OPS_OPERATION_LIST)
      ).listOperations({
        limit,
        offset,
        status: query.status,
        type: query.type,
        instanceId: query.instanceId,
      }),
    );
    return c.json(
      {
        data: { operations: result.data },
        pagination: result.pagination,
        meta: meta(c),
      },
      200,
    );
  });
  app.openapi(controllerOperationRoute, async (c) =>
    c.json(
      {
        data: await (
          await controllerRead(c, PERMISSIONS.OPS_OPERATION_LIST)
        ).getOperation(c.req.valid("param").id),
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerQuarantinesRoute, async (c) =>
    c.json(
      {
        data: {
          quarantines: await (
            await controllerRead(c, PERMISSIONS.OPS_CLEANUP_LIST)
          ).listQuarantines(c.req.valid("query")),
        },
        meta: meta(c),
      },
      200,
    ),
  );
  app.openapi(controllerAuditRoute, async (c) =>
    c.json(
      {
        data: {
          events: await (
            await controllerRead(c, PERMISSIONS.SYSTEM_AUDIT_LIST)
          ).listAuditEvents(),
        },
        meta: meta(c),
      },
      200,
    ),
  );

  app.openapi(controllerCreateRoute, async (c) => {
    const body = c.req.valid("json");
    if (options.licenseService) {
      const { client } = await controllerWrite(
        c,
        PERMISSIONS.CLOUD_INSTANCE_CREATE,
      );
      options.licenseService.assertCanOpenControlSession();
      const instances = await client.listInstances();
      options.licenseService.assertCanCreateInstance(
        instances.filter((instance) => instance.observedState !== "deleted")
          .length,
      );
    }
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CLOUD_INSTANCE_CREATE,
      "instance.create",
      "instance",
      "pending-allocation",
      body,
      (client, key, identity) => client.createInstance(body, key, identity),
    );
    return c.json({ data: result, meta: meta(c) }, 202);
  });
  app.openapi(controllerRenameRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CLOUD_INSTANCE_RENAME,
      "instance.rename",
      "instance",
      id,
      body,
      async (client, key, identity) => {
        await requireCurrentInstance(client, id, body.expectedUpdatedAt);
        await client.renameInstance(id, body.displayName, key, identity);
        return instanceView(await client.getInstance(id));
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  app.openapi(controllerReconfigureRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (Object.keys(body.patch).length === 0)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "配置调整请求没有包含任何要修改的参数",
        400,
      );
    if (!body.acknowledgeImpact)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "必须确认配置调整对运行实例的影响",
        400,
      );
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CLOUD_INSTANCE_RECONFIGURE,
      "instance.reconfigure",
      "instance",
      id,
      body,
      async (client, key, identity) => {
        await requireCurrentInstance(client, id, body.expectedUpdatedAt);
        // Any accepted configuration change can recreate the container or pull
        // the device out of STF, so an active control session would be cut off
        // mid-use. The barrier refuses instead of guessing which fields are safe.
        if (!options.controllerControlBarrier)
          throw new PlatformError(
            "LIFECYCLE_CONFLICT",
            "控制会话屏障不可用，配置调整已拒绝",
            409,
            true,
          );
        await options.controllerControlBarrier.assertNoActiveControl(id);
        return client.reconfigureInstance(id, body.patch, key, identity);
      },
    );
    return c.json({ data: result, meta: meta(c) }, 202);
  });
  app.openapi(controllerActionRoute, async (c) => {
    const { id } = c.req.valid("param");
    const action = c.req.valid("param").action as LifecycleAction;
    const body = c.req.valid("json");
    const permissionByAction: Record<LifecycleAction, string> = {
      start: PERMISSIONS.CLOUD_INSTANCE_START,
      stop: PERMISSIONS.CLOUD_INSTANCE_STOP,
      reset: PERMISSIONS.CLOUD_INSTANCE_RESET,
      rebuild: PERMISSIONS.CLOUD_INSTANCE_REBUILD,
      delete: PERMISSIONS.CLOUD_INSTANCE_DELETE,
    };
    const dangerous = action !== "start";
    if (dangerous && body.confirm !== id)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "危险操作确认必须精确输入实例 ID",
        400,
      );
    if (
      ["reset", "rebuild", "delete"].includes(action) &&
      !body.acknowledgeDataLoss
    )
      throw new PlatformError(
        "VALIDATION_FAILED",
        "必须确认数据与恢复影响",
        400,
      );
    const result = await performControllerMutation(
      c,
      permissionByAction[action],
      `instance.${action}`,
      "instance",
      id,
      body,
      async (client, key, identity) => {
        await requireCurrentInstance(client, id, body.expectedUpdatedAt);
        if (dangerous) {
          if (!options.controllerControlBarrier)
            throw new PlatformError(
              "LIFECYCLE_CONFLICT",
              "控制会话屏障不可用，生命周期操作已拒绝",
              409,
              true,
            );
          await options.controllerControlBarrier.assertNoActiveControl(id);
        }
        return client.scheduleInstanceAction(
          id,
          action,
          action === "rebuild" ? { resetData: body.resetData } : {},
          key,
          identity,
        );
      },
    );
    return c.json({ data: result, meta: meta(c) }, 202);
  });
  // Purging is the last step after a delete, so it shares the delete
  // permission: whoever may remove an instance may remove what is left of it.
  app.openapi(controllerPurgeRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.confirm !== id)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "彻底删除确认必须精确输入实例 ID",
        400,
      );
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CLOUD_INSTANCE_DELETE,
      "instance.purge",
      "instance",
      id,
      body,
      async (client, key, identity) => {
        await requireCurrentInstance(client, id, body.expectedUpdatedAt);
        return client.purgeInstance(id, key, identity);
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  app.openapi(controllerRenewRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CLOUD_INSTANCE_RENEW,
      "instance.lease.renew",
      "instance",
      id,
      body,
      async (client, key, identity) => {
        await requireCurrentInstance(client, id, body.expectedUpdatedAt);
        await client.renewLease(id, body.ttlSeconds, key, identity);
        return instanceView(await client.getInstance(id));
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  app.openapi(controllerCancelRoute, async (c) => {
    const { id } = c.req.valid("param");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.OPS_OPERATION_CANCEL,
      "operation.cancel",
      "operation",
      id,
      {},
      async (client, key, identity) => {
        await client.cancelOperation(id, key, identity);
        return client.getOperation(id);
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  app.openapi(controllerRequeueRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.confirm !== id)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "清理重试确认必须精确输入记录 ID",
        400,
      );
    await performControllerMutation(
      c,
      PERMISSIONS.OPS_CLEANUP_REQUEUE,
      "quarantine.requeue",
      "quarantine",
      id,
      body,
      async (client, key, identity) => {
        await client.requeueQuarantine(
          id,
          body.resetFailureBudget,
          key,
          identity,
        );
        return {};
      },
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });
  app.openapi(controllerImagePullRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_IMAGE_PULL,
      "catalog.image.pull",
      "image",
      body.reference,
      body,
      (client, key, identity) =>
        client.pullImage(body.reference, key, identity),
    );
    return c.json({ data: result, meta: meta(c) }, 202);
  });
  app.openapi(controllerImagePullCancelRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_IMAGE_PULL,
      "catalog.image.pull.cancel",
      "image",
      body.reference,
      body,
      (client, key, identity) =>
        client.cancelImagePull(body.reference, key, identity),
    );
    return c.json({ data: result, meta: meta(c) }, 202);
  });
  app.openapi(controllerLocalImageRemoveRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_IMAGE_PULL,
      "catalog.image.local.remove",
      "image",
      body.reference,
      body,
      (client, key, identity) =>
        client.removeLocalImage(body.reference, key, identity),
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  // Probing an upstream writes nothing, but it opens an outbound connection on
  // an operator's behalf and is reached over the signed mutation path like
  // every other Controller call, so it runs through the same helper. The
  // permission is the one that governs editing a network profile: anyone who
  // can change the egress can test it.
  // Building an image is governed by the permission that creates catalog
  // records: the build's consequence is a published image, and the bytes it
  // downloads are pinned by checksum rather than chosen by the caller.
  app.openapi(controllerImageBuildStartRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_IMAGE_CREATE,
      "catalog.image.build",
      "image",
      `${body.version}-r${body.revision}`,
      body,
      (client, key, identity) => client.startImageBuild(body, key, identity),
    );
    return c.json({ data: result, meta: meta(c) }, 202);
  });
  app.openapi(controllerImageBuildCancelRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_IMAGE_CREATE,
      "catalog.image.build.cancel",
      "image",
      body.tag,
      body,
      (client, key, identity) =>
        client.cancelImageBuild(body.tag, key, identity),
    );
    return c.json({ data: result, meta: meta(c) }, 202);
  });
  app.openapi(controllerProxyCheckRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_NETWORK_UPDATE,
      "catalog.network.check",
      "proxy-profile",
      body.host ? `${body.mode}://${body.host}:${body.port ?? ""}` : body.mode,
      body,
      (client, key, identity) => client.checkProxyProfile(body, key, identity),
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  app.openapi(controllerImageUpsertRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.id !== id)
      throw new PlatformError("VALIDATION_FAILED", "路径与镜像 ID 不一致", 400);
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_IMAGE_UPDATE,
      "catalog.image.upsert",
      "image",
      id,
      body,
      async (client, key, identity) => {
        await client.upsertImage(id, body, key, identity);
        return body;
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  app.openapi(controllerImageDeleteRoute, async (c) => {
    const { id } = c.req.valid("param");
    await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_IMAGE_UPDATE,
      "catalog.image.delete",
      "image",
      id,
      {},
      async (client, key, identity) => {
        await client.deleteImage(id, key, identity);
        return {};
      },
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });
  app.openapi(controllerResourceDeleteRoute, async (c) => {
    const { id } = c.req.valid("param");
    await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_SPEC_UPDATE,
      "catalog.resource-profile.delete",
      "resource_profile",
      id,
      {},
      async (client, key, identity) => {
        await client.deleteResourceProfile(id, key, identity);
        return {};
      },
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });
  app.openapi(controllerProxyDeleteRoute, async (c) => {
    const { id } = c.req.valid("param");
    await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_NETWORK_UPDATE,
      "catalog.network.delete",
      "proxy-profile",
      id,
      {},
      async (client, key, identity) => {
        await client.deleteProxyProfile(id, key, identity);
        return {};
      },
    );
    return c.json({ data: {}, meta: meta(c) }, 200);
  });
  app.openapi(controllerResourceUpsertRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.id !== id)
      throw new PlatformError("VALIDATION_FAILED", "路径与规格 ID 不一致", 400);
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_SPEC_UPDATE,
      "catalog.resource-profile.upsert",
      "resource_profile",
      id,
      body,
      async (client, key, identity) => {
        await client.upsertResourceProfile(id, body, key, identity);
        return body;
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });
  app.openapi(controllerProxyUpsertRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.id !== id)
      throw new PlatformError(
        "VALIDATION_FAILED",
        "路径与网络策略 ID 不一致",
        400,
      );
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_NETWORK_UPDATE,
      "catalog.proxy-profile.upsert",
      "proxy_profile",
      id,
      body,
      async (client, key, identity) => {
        await client.upsertProxyProfile(id, body, key, identity);
        return body;
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });

  app.openapi(controllerDeviceUpsertRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.id !== id)
      throw new PlatformError("VALIDATION_FAILED", "路径与画像 ID 不一致", 400);
    const result = await performControllerMutation(
      c,
      PERMISSIONS.CATALOG_DEVICE_UPDATE,
      "catalog.device-profile.upsert",
      "device_profile",
      id,
      body,
      async (client, key, identity) => {
        await client.upsertDeviceProfile(id, body, key, identity);
        return body;
      },
    );
    return c.json({ data: result, meta: meta(c) }, 200);
  });

  // MCP over Streamable HTTP. Mounted outside the OpenAPI router: JSON-RPC is
  // one path carrying many request shapes, which an OpenAPI document describes
  // badly, and this schema is a contract other things are generated from.
  app.post("/mcp", async (c) => {
    if (!options.phase3Service)
      throw new PlatformError("FEATURE_DISABLED", "MCP 入口未启用", 503);
    // A bearer session token, the same credential the CLI stores. Deliberately
    // not a second credential path: 0.4.0 built token scoping, revocation and
    // the CSRF exemption around this one, and MCP has no reason to be special.
    const actor = await authenticate(c);
    const service = options.phase3Service;
    const requestEvidence = evidence(c);

    // Held leases come from the platform rather than from memory. HTTP has no
    // session to hold them in, and the control session is the real record of
    // what this user has - which is also what makes a lease survive a crashed
    // agent and get reclaimed by its own idle timeout.
    const open = await service.listRemoteAdb(actor, requestEvidence);
    // A running Agent opens remote ADB as the same user; its endpoint is not
    // this caller's lease. Counting it let lease_device hand the Agent's
    // device to an MCP client mid-run, and made it the default target.
    const agentRuns = options.agentRunRegistry;
    const ownEndpoints: typeof open.endpoints = [];
    for (const endpoint of open.endpoints)
      if (!(agentRuns && (await agentRuns.isDrivenByAgent(endpoint.sessionId))))
        ownEndpoints.push(endpoint);
    const held = new Map<string, McpDeviceLease>(
      ownEndpoints.map((endpoint) => [
        endpoint.instanceId,
        {
          instanceId: endpoint.instanceId,
          displayName: endpoint.instanceId,
          controlSessionId: endpoint.sessionId,
          endpoint: endpoint.endpoint,
          expiresAt: endpoint.expiresAt,
        },
      ]),
    );

    const platform: McpPlatformPort = {
      listDevices: async () => {
        const instances = await service.listPool(actor, requestEvidence);
        return instances.map((instance) => ({
          id: instance.id,
          displayName: instance.displayName,
          state: instance.controller.observed,
          leased: held.has(instance.id),
        }));
      },
      lease: async (instanceRef) => {
        const instances = await service.listPool(actor, requestEvidence);
        const match =
          instances.find((instance) => instance.id === instanceRef) ??
          instances.find((instance) => instance.displayName === instanceRef);
        if (!match)
          throw new Error(
            `找不到实例 ${instanceRef}。可用：${instances
              .map((instance) => instance.displayName)
              .join("、")}`,
          );
        const existing = held.get(match.id);
        if (existing) return { ...existing, displayName: match.displayName };
        const sessions = await service.listControlSessions(actor);
        const active = sessions.find(
          (session) =>
            session.instanceId === match.id && session.status === "active",
        );
        // Reuse a session the operator already holds rather than fighting the
        // console for the device; a second acquire would be refused anyway.
        // Not one a running Agent is driving: that is a takeover, not a lease.
        if (active && options.agentRunRegistry)
          await options.agentRunRegistry.assertNotDrivingSession(active.id);
        let sessionId = active?.id;
        if (!sessionId) {
          const acquired = await service.acquireControl(
            actor,
            match.id,
            randomUUID(),
            requestEvidence,
          );
          // acquireControl answers with nothing when the operation is still in
          // flight. Saying so beats handing back a lease with no session.
          if (!acquired)
            throw new PlatformError(
              "LIFECYCLE_CONFLICT",
              "控制会话正在建立中，请稍后重试",
              409,
              true,
            );
          sessionId = acquired.id;
        }
        const endpoint = await service.openRemoteAdb(
          actor,
          sessionId,
          requestEvidence,
        );
        const lease: McpDeviceLease = {
          instanceId: match.id,
          displayName: match.displayName,
          controlSessionId: sessionId,
          endpoint: endpoint.endpoint,
          expiresAt: endpoint.expiresAt ?? null,
        };
        held.set(match.id, lease);
        return lease;
      },
      release: async (instanceRef) => {
        const lease = held.get(instanceRef);
        if (!lease) return;
        held.delete(instanceRef);
        await service
          .closeRemoteAdb(actor, lease.controlSessionId, requestEvidence)
          .catch(() => undefined);
        await service.releaseControl(
          actor,
          lease.controlSessionId,
          false,
          requestEvidence,
        );
      },
      heldLeases: () => [...held.values()],
    };

    const body = (await c.req
      .json()
      .catch(() => null)) as McpJsonRpcRequest | null;
    if (!body || typeof body !== "object")
      throw new PlatformError("VALIDATION_FAILED", "请求体不是 JSON-RPC", 400);

    // The bridge is how this process reaches a device. Without it configured
    // the endpoint still works, with the lease tools only.
    const device =
      options.bridgeServiceKey && options.bridgeBaseUrl
        ? createBridgeDevicePort({
            bridgeBaseUrl: options.bridgeBaseUrl,
            publicBaseUrl: options.publicBaseUrl,
            serviceKey: options.bridgeServiceKey,
            sessionToken: bearerSessionToken(c) ?? "",
            issueTicket: async (
              endpoint: string,
              capabilities: readonly string[],
            ) => {
              const lease = [...held.values()].find(
                (candidate) => candidate.endpoint === endpoint,
              );
              if (!lease)
                throw new Error(`没有持有 ${endpoint} 的租约，先 lease_device`);
              const issued = await service.issueTicket(
                actor,
                lease.controlSessionId,
                // The adapter names capabilities from the bridge's own enum;
                // issueTicket still caps them by the actor's permissions.
                [...capabilities] as Parameters<
                  Phase3Service["issueTicket"]
                >[2],
                requestEvidence,
              );
              return {
                ticket: issued.value,
                // The path the ticket was minted for, rather than one built
                // here: the bridge decides where its control channel lives.
                websocketPath: issued.websocketPath,
              };
            },
          })
        : undefined;

    const reply = await handleMcpRequest(body, {
      platform,
      device,
      vision:
        options.vision && options.automationContents
          ? withPlatformTemplates(
              options.vision,
              options.automationContents,
              actor.user.id,
            )
          : options.vision,
      scripts:
        options.scriptRegistry && options.automationEngine
          ? createMcpScriptCatalog({
              scripts: options.scriptRegistry,
              jobs: options.automationEngine,
              actorUserId: actor.user.id,
              ownerUserId: actor.user.id,
              audit: createJobAuditContext({
                actorUserId: actor.user.id,
                actorLabel: actor.user.username,
                actorType: jobMutationActor(c, actor).actorType,
                correlationId: c.get("correlationId"),
              }),
              jobAudit: options.jobAudit,
            })
          : undefined,
      scopes: actor.profile.permissions,
      audit: async (record) => {
        await service.auditAgentToolCall(actor, requestEvidence, record);
      },
    });
    // A notification takes no reply, ever.
    if (!reply) return c.body(null, 202);
    return c.json(reply, 200);
  });

  app.post("/internal/v1/control-tickets:consume", async (c) => {
    if (!options.phase3Service || !options.bridgeServiceKey)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "Phase 4 ticket consumer 未启用",
        503,
      );
    const authorization = c.req.header("authorization") ?? "";
    const candidate = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    const digest = (value: string) =>
      Buffer.from(createHash("sha256").update(value).digest("hex"));
    if (!timingSafeEqual(digest(options.bridgeServiceKey), digest(candidate)))
      throw new PlatformError("AUTH_REQUIRED", "Bridge 服务认证失败", 401);
    const parsed = z
      .object({
        ticket: z.string().min(32).max(256),
        sessionId: z.uuid(),
        webSessionToken: z.string().min(32).max(256),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    // A missing or malformed ticket is the caller's, not a server fault: the
    // bridge maps this to 401 instead of a 502 "STF command failed".
    if (!parsed.success)
      throw new PlatformError("CONTROL_TICKET_INVALID", "控制票据无效", 401);
    const input = parsed.data;
    return c.json(
      {
        data: await options.phase3Service.consumeTicket(
          input.ticket,
          input.sessionId,
          input.webSessionToken,
        ),
        meta: meta(c),
      },
      200,
    );
  });

  app.post("/internal/v1/control-sessions:validate", async (c) => {
    if (!options.phase3Service || !options.bridgeServiceKey)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "Phase 4 grant validator 未启用",
        503,
      );
    const authorization = c.req.header("authorization") ?? "";
    const candidate = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    const digest = (value: string) =>
      Buffer.from(createHash("sha256").update(value).digest("hex"));
    if (!timingSafeEqual(digest(options.bridgeServiceKey), digest(candidate)))
      throw new PlatformError("AUTH_REQUIRED", "Bridge 服务认证失败", 401);
    const input = z
      .object({
        sessionId: z.uuid(),
        webSessionId: z.uuid(),
        userId: z.uuid(),
        authzVersion: z.number().int().positive(),
        instanceId: z.string().min(1),
        serial: z.string().min(1),
        capabilities: z.array(phase4CapabilitySchema).min(1),
      })
      .strict()
      .parse(await c.req.json());
    await options.phase3Service.validateGrant(input);
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  app.post("/internal/v1/control-actions:audit", async (c) => {
    if (!options.phase3Service || !options.bridgeServiceKey)
      throw new PlatformError("FEATURE_DISABLED", "Phase 4 audit 未启用", 503);
    const authorization = c.req.header("authorization") ?? "";
    const candidate = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    const digest = (value: string) =>
      Buffer.from(createHash("sha256").update(value).digest("hex"));
    if (!timingSafeEqual(digest(options.bridgeServiceKey), digest(candidate)))
      throw new PlatformError("AUTH_REQUIRED", "Bridge 服务认证失败", 401);
    const input = z
      .object({
        grant: phase4TicketGrantSchema,
        eventId: z.uuid(),
        action: controlAuditActionSchema,
        result: z.enum(["succeeded", "failed", "canceled"]),
        errorCode: z
          .string()
          .regex(/^[A-Z0-9_]{3,64}$/)
          .optional(),
        metadata: z
          .record(
            z.string().regex(/^[a-z][A-Za-z0-9]{0,31}$/),
            z.union([z.string().max(256), z.number(), z.boolean(), z.null()]),
          )
          .optional(),
      })
      .strict()
      .parse(await c.req.json());
    await options.phase3Service.auditControlAction(input.grant, input);
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  // 03 §3.5: the remote-ADB relay asks for the keys it may accept.
  app.post("/internal/v1/remote-adb:keys", async (c) => {
    if (!options.phase3Service || !options.bridgeServiceKey)
      throw new PlatformError("FEATURE_DISABLED", "远程 ADB 中继未启用", 503);
    const authorization = c.req.header("authorization") ?? "";
    const candidate = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    const digest = (value: string) =>
      Buffer.from(createHash("sha256").update(value).digest("hex"));
    if (!timingSafeEqual(digest(options.bridgeServiceKey), digest(candidate)))
      throw new PlatformError("AUTH_REQUIRED", "Bridge 服务认证失败", 401);
    const input = z
      .object({ controlSessionId: z.uuid() })
      .strict()
      .parse(await c.req.json());
    return c.json(
      {
        data: await options.phase3Service.remoteAdbKeys(input.controlSessionId),
        meta: meta(c),
      },
      200,
    );
  });

  // Relay connect / disconnect audit, keyed by control session: a relay
  // connection has no ticket grant (it outlives the browser), so it cannot
  // use control-actions:audit.
  app.post("/internal/v1/remote-adb:audit", async (c) => {
    if (!options.phase3Service || !options.bridgeServiceKey)
      throw new PlatformError("FEATURE_DISABLED", "远程 ADB 中继未启用", 503);
    const authorization = c.req.header("authorization") ?? "";
    const candidate = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    const digest = (value: string) =>
      Buffer.from(createHash("sha256").update(value).digest("hex"));
    if (!timingSafeEqual(digest(options.bridgeServiceKey), digest(candidate)))
      throw new PlatformError("AUTH_REQUIRED", "Bridge 服务认证失败", 401);
    const input = z
      .object({
        controlSessionId: z.uuid(),
        eventId: z.uuid(),
        action: z.enum([
          "stf.control.remote-adb-connect",
          "stf.control.remote-adb-disconnect",
        ]),
        result: z.enum(["succeeded", "failed", "canceled"]),
        errorCode: z
          .string()
          .regex(/^[A-Z0-9_]{3,64}$/)
          .optional(),
        metadata: z
          .record(
            z.string().regex(/^[a-z][A-Za-z0-9]{0,31}$/),
            z.union([z.string().max(256), z.number(), z.boolean(), z.null()]),
          )
          .optional(),
      })
      .strict()
      .parse(await c.req.json());
    await options.phase3Service.auditRemoteAdb(input.controlSessionId, input);
    return c.json({ data: {}, meta: meta(c) }, 200);
  });

  // 03 §3.6: the native remote-adb group's remote-debug.open / .close. Same
  // logic as the REST routes, for the session's holder.
  for (const method of ["post", "delete"] as const)
    app[method](
      "/internal/v1/control-sessions/:id/remote-adb:open",
      async (c) => {
        if (!options.phase3Service || !options.bridgeServiceKey)
          throw new PlatformError(
            "FEATURE_DISABLED",
            "远程 ADB 中继未启用",
            503,
          );
        const authorization = c.req.header("authorization") ?? "";
        const candidate = authorization.startsWith("Bearer ")
          ? authorization.slice(7)
          : "";
        const digest = (value: string) =>
          Buffer.from(createHash("sha256").update(value).digest("hex"));
        if (
          !timingSafeEqual(digest(options.bridgeServiceKey), digest(candidate))
        )
          throw new PlatformError("AUTH_REQUIRED", "Bridge 服务认证失败", 401);
        const id = z.uuid().parse(c.req.param("id"));
        if (method === "delete") {
          await options.phase3Service.closeRemoteAdbForChannel(id, evidence(c));
          return c.json({ data: {}, meta: meta(c) }, 200);
        }
        const opened = await options.phase3Service.openRemoteAdbForChannel(
          id,
          evidence(c),
        );
        return c.json(
          {
            data: { endpoint: opened.endpoint, expiresAt: opened.expiresAt },
            meta: meta(c),
          },
          200,
        );
      },
    );

  registerLicenseRoutes(app, {
    license: options.licenseService,
    meta,
    evidence,
    authenticate,
    bearerSessionToken,
    enforceBrowserMutationBoundary,
    verifyCsrf: (actor, token) => options.authService.verifyCsrf(actor, token),
  });

  registerMobileRoutes(app, {
    config: options.mobileConfig,
    trust: options.mobileTrust,
    meta,
    evidence,
    authenticate,
    bearerSessionToken,
    enforceBrowserMutationBoundary,
    verifyCsrf: (actor, token) => options.authService.verifyCsrf(actor, token),
  });

  registerInboxRoutes(app, {
    inbox:
      options.mobileInbox ??
      new MobileInboxService({
        licenseState: options.licenseService
          ? () => options.licenseService!.snapshot().state
          : undefined,
        jobs: options.automationEngine
          ? () => options.automationEngine!.listJobs()
          : undefined,
        runs: options.agentRunRegistry
          ? (permissions) => options.agentRunRegistry!.list([...permissions])
          : undefined,
        announcement: options.phase3Service
          ? async () => {
              try {
                return readAnnouncement(
                  await options.phase3Service!.getAnnouncement(),
                );
              } catch (error) {
                if (
                  error instanceof PlatformError &&
                  error.code === "FEATURE_DISABLED"
                )
                  return null;
                throw error;
              }
            }
          : undefined,
      }),
    meta,
    authenticate,
  });

  registerDiagnosticsRoutes(app, {
    diagnostics: options.mobileDiagnostics,
    meta,
    evidence,
    authenticate,
  });

  registerPairingRoutes(app, {
    pairing: options.mobilePairing,
    meta,
    evidence,
    authenticate,
    bearerSessionToken,
    enforceBrowserMutationBoundary,
    verifyCsrf: (actor, token) => options.authService.verifyCsrf(actor, token),
    publicOrigin: options.publicBaseUrl,
  });

  app.onError((error, c) => {
    const platformError =
      error instanceof PlatformError
        ? error
        : error instanceof ControllerClientError
          ? new PlatformError(
              errorCodeSchema
                .catch("CONTROLLER_OPERATION_FAILED")
                .parse(error.platformCode),
              error.message,
              error.status === 400
                ? 400
                : error.status === 404
                  ? 404
                  : error.status === 409
                    ? 409
                    : error.status === 502
                      ? 502
                      : 503,
              error.retryable,
              { controllerCode: error.controllerCode },
            )
          : new PlatformError("INTERNAL_ERROR", "服务内部错误", 500);
    metrics.observeError(platformError.code);
    // An unmapped error becomes a bare INTERNAL_ERROR with nothing recorded
    // anywhere, which makes a 500 impossible to diagnose from the outside —
    // the request log shows only the status. Mapped errors already carry their
    // own code and are logged by the request line, so only the unmapped ones
    // are worth a stack: they are our own bugs, not remote content.
    if (platformError.code === "INTERNAL_ERROR")
      process.stdout.write(
        `${JSON.stringify({
          event: "platform.unhandled-error",
          requestId: c.get("requestId") ?? null,
          method: c.req.method,
          path: c.req.path,
          errorType: error instanceof Error ? error.name : typeof error,
          message:
            error instanceof Error ? error.message.slice(0, 512) : undefined,
          stack:
            error instanceof Error
              ? error.stack?.split("\n").slice(0, 6).join(" | ")
              : undefined,
        })}\n`,
      );
    const body: ApiError = {
      error: {
        code: platformError.code,
        message: platformError.message,
        retryable: platformError.retryable,
        ...(platformError.details ? { details: platformError.details } : {}),
      },
      meta: meta(c),
    };
    return c.json(body, platformError.status);
  });

  return app;
};

export const createOpenApiDocument = (
  app: ReturnType<typeof createPlatformApp>,
): object =>
  app.getOpenAPIDocument({
    openapi: "3.1.0",
    info: { title: "Redroid Cloud Platform API", version: "0.1.0" },
    servers: [{ url: "/" }],
  });
