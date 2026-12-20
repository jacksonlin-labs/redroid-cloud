import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";

import {
  PERMISSIONS,
  apiErrorSchema,
  apiSuccessSchema,
  mobileConfigSchema,
  mobileSettingsUpdateSchema,
  mobileTrustSchema,
} from "@redroid/shared";
import type { Context } from "hono";

import { PlatformError } from "../auth/errors.js";
import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import type { MobileConfigService } from "./mobile-config.js";
import type { MobileTrustService } from "./mobile-trust.js";

type MobileEnv = {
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

const mobileErrors = {
  400: jsonResponse(apiErrorSchema, "Mobile settings were rejected."),
  401: jsonResponse(apiErrorSchema, "Authentication is required."),
  403: jsonResponse(apiErrorSchema, "Permission or browser boundary rejected the request."),
  503: jsonResponse(apiErrorSchema, "Mobile configuration is unavailable."),
} as const;

const getConfigRoute = createRoute({
  method: "get",
  path: "/api/v1/mobile/config",
  tags: ["mobile"],
  responses: {
    200: jsonResponse(apiSuccessSchema(mobileConfigSchema), "Public mobile configuration."),
    503: mobileErrors[503],
  },
});

const getTrustRoute = createRoute({
  method: "get",
  path: "/api/v1/mobile/trust",
  tags: ["mobile"],
  responses: {
    200: jsonResponse(apiSuccessSchema(mobileTrustSchema), "TLS anchors for the mobile app."),
    503: mobileErrors[503],
  },
});

const getSettingsRoute = createRoute({
  method: "get",
  path: "/api/v1/mobile/settings",
  tags: ["mobile"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(mobileSettingsUpdateSchema),
      "Stored mobile settings.",
    ),
    ...mobileErrors,
  },
});

const putSettingsRoute = createRoute({
  method: "put",
  path: "/api/v1/mobile/settings",
  tags: ["mobile"],
  request: {
    headers: csrfHeaders,
    body: {
      content: { "application/json": { schema: mobileSettingsUpdateSchema } },
    },
  },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(mobileSettingsUpdateSchema),
      "Mobile settings saved.",
    ),
    ...mobileErrors,
  },
});

export type MobileRouteDeps = {
  config?: MobileConfigService;
  trust?: MobileTrustService;
  meta: (c: { get: (name: "requestId" | "correlationId") => string }) => {
    requestId: string;
    correlationId: string;
  };
  evidence: (c: Context<MobileEnv>) => RequestEvidence;
  authenticate: (c: Context<MobileEnv>) => Promise<AuthenticatedActor>;
  bearerSessionToken: (c: Context<MobileEnv>) => string | null;
  enforceBrowserMutationBoundary: (c: Context<MobileEnv>) => void;
  verifyCsrf: (actor: AuthenticatedActor, token: string | null) => void;
};

function requireConfig(deps: MobileRouteDeps): MobileConfigService {
  if (!deps.config)
    throw new PlatformError("FEATURE_DISABLED", "移动端配置尚未启用", 503);
  return deps.config;
}

function requireTrust(deps: MobileRouteDeps): MobileTrustService {
  if (!deps.trust)
    throw new PlatformError("FEATURE_DISABLED", "移动端信任信息尚未启用", 503);
  return deps.trust;
}

function requirePermission(actor: AuthenticatedActor): void {
  if (!actor.profile.permissions.includes(PERMISSIONS.SYSTEM_MOBILE_MANAGE))
    throw new PlatformError("PERMISSION_DENIED", "没有管理移动端设置的权限", 403);
}

export function registerMobileRoutes(
  app: OpenAPIHono<MobileEnv>,
  deps: MobileRouteDeps,
): void {
  app.openapi(getConfigRoute, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(
      { data: await requireConfig(deps).config(), meta: deps.meta(c) },
      200,
    );
  });

  app.openapi(getTrustRoute, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(
      { data: await requireTrust(deps).read(), meta: deps.meta(c) },
      200,
    );
  });

  app.openapi(getSettingsRoute, async (c) => {
    const actor = await deps.authenticate(c);
    requirePermission(actor);
    return c.json(
      { data: await requireConfig(deps).settings(), meta: deps.meta(c) },
      200,
    );
  });

  app.openapi(putSettingsRoute, async (c) => {
    const bearer = deps.bearerSessionToken(c) !== null;
    if (!bearer) deps.enforceBrowserMutationBoundary(c);
    const actor = await deps.authenticate(c);
    requirePermission(actor);
    if (!bearer) deps.verifyCsrf(actor, c.req.header("x-csrf-token") ?? null);
    const data = await requireConfig(deps).updateSettings(
      c.req.valid("json"),
      { userId: actor.user.id, label: actor.user.username },
      deps.evidence(c),
    );
    return c.json({ data, meta: deps.meta(c) }, 200);
  });
}
