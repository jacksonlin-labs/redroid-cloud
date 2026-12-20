import { randomBytes } from "node:crypto";

import { createRoute, z } from "@hono/zod-openapi";
import {
  MOBILE_SCOPES,
  apiErrorSchema,
  mobileLoginRequestSchema,
  mobileLoginResponseSchema,
  mobileLogoutRequestSchema,
} from "@redroid/shared";

import type { LicenseService } from "../license/license-service.js";
import type { AuthenticatedActor, RequestEvidence } from "./model.js";
import { hashOpaqueSecret } from "./crypto.js";
import { PlatformError } from "./errors.js";
import type { AuthService } from "./service.js";

const MOBILE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: apiErrorSchema } },
});

export const mobileLoginRoute = createRoute({
  method: "post",
  path: "/api/v1/auth/mobile/login",
  tags: ["auth"],
  request: {
    body: {
      content: { "application/json": { schema: mobileLoginRequestSchema } },
    },
  },
  responses: {
    200: {
      description:
        "Mobile API token, returned once, and the session exchanged from it. No cookie is set.",
      content: { "application/json": { schema: mobileLoginResponseSchema } },
    },
    400: errorResponse("Validation failed."),
    401: errorResponse("Account or password was rejected."),
    403: errorResponse(
      "Password must be changed on the web console, or the account cannot open a control session.",
    ),
    429: errorResponse("Shared login rate limit was exceeded."),
  },
});

export const mobileLogoutRoute = createRoute({
  method: "post",
  path: "/api/v1/auth/mobile/logout",
  tags: ["auth"],
  request: {
    body: {
      required: false,
      content: { "application/json": { schema: mobileLogoutRequestSchema } },
    },
  },
  responses: {
    204: {
      description: "Mobile API token and the current session were revoked.",
    },
    401: errorResponse("Authentication is required or the session is invalid."),
    403: errorResponse(
      "The session was not exchanged from a mobile API token.",
    ),
  },
});

/**
 * A sign-in from a phone replaces the same user's earlier token for that
 * phone (same `mobile:<platform>:<deviceName>`), so reinstalling the App or
 * losing its keystore does not use up another licensed device slot.
 */
export type MobileSlotOptions = {
  license?: LicenseService;
  releaseControlSessions?: (
    webSessionIds: readonly string[],
    evidence: RequestEvidence,
  ) => Promise<void>;
};

export const mobileTokenName = (
  platform: "android" | "ios",
  deviceName: string,
): string => `mobile:${platform}:${deviceName}`;

async function sameDeviceTokenIds(
  auth: AuthService,
  userId: string,
  name: string,
  now: Date,
): Promise<string[]> {
  const rows = await auth.listMobileDevices(userId);
  return rows
    .filter(
      (row) =>
        row.name === name && (row.expiresAt === null || row.expiresAt > now),
    )
    .map((row) => row.id);
}

/** 01 §5 license gate, not counting the tokens this sign-in will replace. */
export async function assertMobileSlot(
  auth: AuthService,
  license: LicenseService | undefined,
  userId: string,
  name: string,
  now = new Date(),
): Promise<void> {
  if (!license) return;
  const replaced = await sameDeviceTokenIds(auth, userId, name, now);
  license.assertMobileAccess(
    (await license.countActiveMobileDevices()) - replaced.length,
  );
}

const displayNameFor = (nickname: string | null, username: string): string =>
  nickname && nickname.trim().length > 0 ? nickname : username;

export async function loginMobile(
  auth: AuthService,
  input: z.infer<typeof mobileLoginRequestSchema>,
  evidence: RequestEvidence,
  slot: MobileSlotOptions = {},
): Promise<z.infer<typeof mobileLoginResponseSchema>> {
  const issued = await auth.login(
    input.username,
    input.password,
    null,
    evidence,
  );
  try {
    if (issued.context.session.passwordChangeRequired) {
      if (!input.newPassword)
        throw new PlatformError(
          "AUTH_PASSWORD_CHANGE_REQUIRED",
          "需要先在网页控制台修改密码",
          403,
        );
      await auth.applyRequiredPasswordChange(
        issued.context.profile.id,
        input.password,
        input.newPassword,
        evidence,
      );
    }
    return await issueMobileCredential(
      auth,
      {
        userId: issued.context.profile.id,
        username: issued.context.profile.username,
        nickname: issued.context.profile.nickname,
        permissions: issued.context.profile.permissions,
        platform: input.platform,
        deviceName: input.deviceName,
        auditAction: "auth.mobile.login",
        auditMetadata: { platform: input.platform },
      },
      evidence,
      slot,
    );
  } finally {
    await auth.discardIssuedSession(issued.token, evidence);
  }
}

export async function issueMobileCredential(
  auth: AuthService,
  input: {
    userId: string;
    username: string;
    nickname: string | null;
    permissions: readonly string[];
    platform: "android" | "ios";
    deviceName: string;
    auditAction: "auth.mobile.login" | "auth.mobile.pair";
    auditMetadata: Record<string, string | number>;
  },
  evidence: RequestEvidence,
  slot: MobileSlotOptions = {},
): Promise<z.infer<typeof mobileLoginResponseSchema>> {
  const name = mobileTokenName(input.platform, input.deviceName);
  const replaced = await sameDeviceTokenIds(
    auth,
    input.userId,
    name,
    new Date(),
  );
  if (slot.license)
    slot.license.assertMobileAccess(
      (await slot.license.countActiveMobileDevices()) - replaced.length,
    );
  let apiTokenId: string | null = null;
  try {
    const scopes = MOBILE_SCOPES.filter((scope) =>
      input.permissions.includes(scope),
    );
    if (!scopes.includes("control:session:open"))
      throw new PlatformError(
        "MOBILE_NOT_PERMITTED",
        "你的账号没有远程控制权限",
        403,
      );
    const token = `rdp_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + MOBILE_TOKEN_TTL_MS);
    const created = await auth.createMobileApiToken({
      userId: input.userId,
      name,
      prefix: token.slice(0, 12),
      tokenHash: hashOpaqueSecret(token),
      scopes,
      expiresAt,
    });
    apiTokenId = created.id;
    const exchanged = await auth.exchangeApiToken(token, evidence);
    await auth.recordMobileAudit({
      action: input.auditAction,
      userId: input.userId,
      actorLabel: input.username,
      sessionId: exchanged.context.session.id,
      evidence,
      metadata: {
        apiTokenId: created.id,
        scopeCount: scopes.length,
        ...input.auditMetadata,
      },
    });
    for (const oldTokenId of replaced)
      await replaceMobileToken(auth, slot, {
        oldTokenId,
        newTokenId: created.id,
        userId: input.userId,
        username: input.username,
        sessionId: exchanged.context.session.id,
        evidence,
      });
    return mobileLoginResponseSchema.parse({
      apiToken: {
        id: created.id,
        token,
        expiresAt: expiresAt.toISOString(),
      },
      session: {
        token: exchanged.token,
        expiresAt: exchanged.context.session.absoluteExpiresAt,
      },
      profile: {
        id: input.userId,
        username: input.username,
        displayName: displayNameFor(input.nickname, input.username),
      },
    });
  } catch (error) {
    if (apiTokenId) await auth.revokeMobileApiToken(apiTokenId);
    throw error;
  }
}

async function replaceMobileToken(
  auth: AuthService,
  slot: MobileSlotOptions,
  input: {
    oldTokenId: string;
    newTokenId: string;
    userId: string;
    username: string;
    sessionId: string;
    evidence: RequestEvidence;
  },
): Promise<void> {
  const sessionIds = await auth.listMobileSessionIds(input.oldTokenId);
  await auth.revokeMobileApiToken(input.oldTokenId);
  for (const sessionId of sessionIds)
    await auth.revokeSessionById(
      sessionId,
      "mobile_device_replaced",
      input.username,
      input.evidence,
    );
  await slot.releaseControlSessions?.(sessionIds, input.evidence);
  await auth.recordMobileAudit({
    action: "auth.mobile.device.revoke",
    userId: input.userId,
    actorLabel: input.username,
    sessionId: input.sessionId,
    evidence: input.evidence,
    metadata: {
      tokenId: input.oldTokenId,
      reason: "replaced",
      replacedBy: input.newTokenId,
    },
  });
}

export async function logoutMobile(
  auth: AuthService,
  actor: AuthenticatedActor,
  evidence: RequestEvidence,
  presentedApiToken?: string,
): Promise<void> {
  // Prefer the token the app presents: sessions from a later
  // /auth/api-token-session exchange have no login audit event to follow.
  const presented = presentedApiToken
    ? await auth.findLiveApiToken(presentedApiToken)
    : null;
  const apiTokenId =
    presented && presented.userId === actor.user.id
      ? presented.tokenId
      : await auth.findMobileLoginApiTokenId(actor.storedSession.id);
  const token = apiTokenId ? await auth.findMobileApiToken(apiTokenId) : null;
  if (
    !apiTokenId ||
    !token ||
    token.userId !== actor.user.id ||
    !token.name.startsWith("mobile:")
  )
    throw new PlatformError(
      "PERMISSION_DENIED",
      "当前会话不是移动端登录会话",
      403,
    );
  await auth.revokeMobileApiToken(apiTokenId);
  await auth.logout(actor, evidence);
  await auth.recordMobileAudit({
    action: "auth.mobile.logout",
    userId: actor.user.id,
    actorLabel: actor.user.username,
    sessionId: actor.storedSession.id,
    evidence,
    metadata: { apiTokenId },
  });
}
