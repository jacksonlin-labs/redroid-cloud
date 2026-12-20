import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";

import {
  PERMISSIONS,
  apiErrorSchema,
  apiSuccessSchema,
  licenseFileSchema,
  licenseStatusSchema,
} from "@redroid/shared";
import type { Context } from "hono";

import { PlatformError } from "../auth/errors.js";
import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import type { LicenseService } from "./license-service.js";

type LicenseEnv = {
  Variables: {
    requestId: string;
    correlationId: string;
    actor: AuthenticatedActor;
  };
};

const jsonResponse = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const csrfHeaders = z.object({
  "x-csrf-token": z.string().min(43).optional(),
});

const licenseErrors = {
  400: jsonResponse(apiErrorSchema, "License file was rejected."),
  401: jsonResponse(apiErrorSchema, "Authentication is required."),
  403: jsonResponse(apiErrorSchema, "Permission or browser boundary rejected the request."),
  409: jsonResponse(apiErrorSchema, "License limit rejected the request."),
  503: jsonResponse(apiErrorSchema, "License service is not enabled."),
} as const;

const getLicenseRoute = createRoute({
  method: "get",
  path: "/api/v1/license",
  tags: ["license"],
  responses: {
    200: jsonResponse(apiSuccessSchema(licenseStatusSchema), "Current deployment license."),
    ...licenseErrors,
  },
});

const putLicenseRoute = createRoute({
  method: "put",
  path: "/api/v1/license",
  tags: ["license"],
  request: {
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: licenseFileSchema } },
    },
  },
  responses: {
    200: jsonResponse(apiSuccessSchema(licenseStatusSchema), "Imported license is now active."),
    ...licenseErrors,
  },
});

export type LicenseRouteDeps = {
  license?: LicenseService;
  meta: (c: { get: (name: "requestId" | "correlationId") => string }) => {
    requestId: string;
    correlationId: string;
  };
  evidence: (c: Context<LicenseEnv>) => RequestEvidence;
  authenticate: (c: Context<LicenseEnv>) => Promise<AuthenticatedActor>;
  bearerSessionToken: (c: Context<LicenseEnv>) => string | null;
  enforceBrowserMutationBoundary: (c: Context<LicenseEnv>) => void;
  verifyCsrf: (actor: AuthenticatedActor, token: string | null) => void;
};

function requireLicense(deps: LicenseRouteDeps): LicenseService {
  if (!deps.license)
    throw new PlatformError("FEATURE_DISABLED", "授权服务尚未启用", 503);
  return deps.license;
}

function requirePermission(actor: AuthenticatedActor, permission: string): void {
  if (!actor.profile.permissions.includes(permission))
    throw new PlatformError("PERMISSION_DENIED", "没有执行该操作的权限", 403);
}

export function registerLicenseRoutes(
  app: OpenAPIHono<LicenseEnv>,
  deps: LicenseRouteDeps,
): void {
  app.openapi(getLicenseRoute, async (c) => {
    const actor = await deps.authenticate(c);
    requirePermission(actor, PERMISSIONS.SYSTEM_LICENSE_VIEW);
    const service = requireLicense(deps);
    return c.json(
      { data: await service.status(), meta: deps.meta(c) },
      200,
    );
  });

  app.openapi(putLicenseRoute, async (c) => {
    const bearer = deps.bearerSessionToken(c) !== null;
    if (!bearer) deps.enforceBrowserMutationBoundary(c);
    const actor = await deps.authenticate(c);
    requirePermission(actor, PERMISSIONS.SYSTEM_LICENSE_MANAGE);
    if (!bearer) deps.verifyCsrf(actor, c.req.header("x-csrf-token") ?? null);
    const service = requireLicense(deps);
    const data = await service.importLicense(
      c.req.valid("json"),
      { userId: actor.user.id, label: actor.user.username },
      deps.evidence(c),
    );
    return c.json({ data, meta: deps.meta(c) }, 200);
  });
}
