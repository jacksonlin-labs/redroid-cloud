import { randomUUID } from "node:crypto";

import {
  MOBILE_SCOPES,
  PERMISSIONS,
  apiErrorSchema,
  mobileLoginResponseSchema,
  type PermissionCode,
} from "@redroid/shared";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashOpaqueSecret, hashPassword } from "./crypto.js";
import { MemoryAuthRepository } from "./memory-repository.js";
import type { AuthUser } from "./model.js";
import { AuthService } from "./service.js";
import { Phase3Service } from "../phase3/service.js";

const password = "correct horse battery staple";

const authOptions = {
  idleTtlMs: 30 * 60_000,
  absoluteTtlMs: 8 * 60 * 60_000,
  loginRateLimitWindowMs: 15 * 60_000,
  loginRateLimitMaxAttempts: 5,
  loginRateLimitBlockMs: 15 * 60_000,
};

const userWith = (
  passwordHash: string,
  overrides: Partial<AuthUser> = {},
): AuthUser => ({
  id: randomUUID(),
  username: "mobile-user",
  email: "mobile-user@example.invalid",
  nickname: "云手机用户",
  passwordHash,
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["developer"],
  permissions: [...MOBILE_SCOPES, PERMISSIONS.SYSTEM_USER_LIST],
  ...overrides,
});

const createApp = (
  user: AuthUser,
  phase3Service?: Phase3Service,
  extraUsers: AuthUser[] = [],
) => {
  const repository = new MemoryAuthRepository([user, ...extraUsers], []);
  const authService = new AuthService(repository, authOptions);
  const app = createPlatformApp({
    authService,
    operations: repository,
    phase3Service,
    allowedOrigins: ["https://platform.test"],
    allowedHosts: ["platform.test"],
  });
  return { app, repository, authService };
};

const login = (
  app: ReturnType<typeof createPlatformApp>,
  body: Record<string, unknown>,
) =>
  app.request("https://platform.test/api/v1/auth/mobile/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Host: "platform.test",
    },
    body: JSON.stringify(body),
  });

describe("mobile login and logout", () => {
  let passwordHash = "";

  beforeAll(async () => {
    passwordHash = await hashPassword(password);
  });

  it("rejects a wrong password", async () => {
    const { app } = createApp(userWith(passwordHash));
    const response = await login(app, {
      username: "mobile-user",
      password: "wrong horse battery staple",
      deviceName: "Pixel",
      platform: "android",
    });
    expect(response.status).toBe(401);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
      "INVALID_CREDENTIALS",
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a password that still has to be changed on the web console", async () => {
    const { app, repository } = createApp(
      userWith(passwordHash, { passwordChangeRequired: true }),
    );
    const response = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "Pixel",
      platform: "android",
    });
    expect(response.status).toBe(403);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
      "AUTH_PASSWORD_CHANGE_REQUIRED",
    );
    expect(repository.mobileApiTokens).toHaveLength(0);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses an account that cannot open a control session", async () => {
    const { app, repository } = createApp(
      userWith(passwordHash, {
        permissions: [PERMISSIONS.DASHBOARD_VIEW],
      }),
    );
    const response = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "Pixel",
      platform: "android",
    });
    expect(response.status).toBe(403);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
      "MOBILE_NOT_PERMITTED",
    );
    expect(repository.mobileApiTokens).toHaveLength(0);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("returns a 30-day mobile token whose scopes are the permission intersection", async () => {
    const { app, repository } = createApp(userWith(passwordHash));
    const response = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "  Pixel 8  ",
      platform: "ios",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    const body = mobileLoginResponseSchema.parse(await response.json());
    expect(body.profile).toEqual({
      id: expect.any(String),
      username: "mobile-user",
      displayName: "云手机用户",
    });
    const expiresIn = Date.parse(body.apiToken.expiresAt) - Date.now();
    expect(expiresIn).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
    expect(expiresIn).toBeLessThan(31 * 24 * 60 * 60 * 1000);
    expect(repository.mobileApiTokens).toEqual([
      expect.objectContaining({
        id: body.apiToken.id,
        name: "mobile:ios:Pixel 8",
        scopes: [...MOBILE_SCOPES],
      }),
    ]);
    const profile = await app.request("https://platform.test/api/v1/profile", {
      headers: {
        Host: "platform.test",
        Authorization: `Bearer ${body.session.token}`,
      },
    });
    expect(profile.status).toBe(200);
    const permissions = (
      (await profile.json()) as { data: { permissions: PermissionCode[] } }
    ).data.permissions;
    expect(new Set(permissions)).toEqual(new Set(MOBILE_SCOPES));
    expect(permissions).not.toContain(PERMISSIONS.SYSTEM_USER_LIST);
    const audited = JSON.stringify(repository.audits);
    expect(repository.audits.map((audit) => audit.action)).toContain(
      "auth.mobile.login",
    );
    expect(audited).not.toContain(body.apiToken.token);
    expect(audited).not.toContain(password);
  });

  it("revokes the API token so a later session exchange is rejected", async () => {
    const { app, repository } = createApp(userWith(passwordHash));
    const response = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "Pixel",
      platform: "android",
    });
    const body = mobileLoginResponseSchema.parse(await response.json());
    const logout = await app.request(
      "https://platform.test/api/v1/auth/mobile/logout",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${body.session.token}`,
        },
      },
    );
    expect(logout.status).toBe(204);
    expect(repository.audits.map((audit) => audit.action)).toContain(
      "auth.mobile.logout",
    );
    const exchanged = await app.request(
      "https://platform.test/api/v1/auth/api-token-session",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${body.apiToken.token}`,
        },
      },
    );
    expect(exchanged.status).toBe(401);
    const profile = await app.request("https://platform.test/api/v1/profile", {
      headers: {
        Host: "platform.test",
        Authorization: `Bearer ${body.session.token}`,
      },
    });
    expect(profile.status).toBe(401);
  });

  it("logs out a session from a later token exchange when the app presents its token", async () => {
    const { app } = createApp(userWith(passwordHash));
    const response = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "Pixel",
      platform: "android",
    });
    const body = mobileLoginResponseSchema.parse(await response.json());
    const exchange = () =>
      app.request("https://platform.test/api/v1/auth/api-token-session", {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${body.apiToken.token}`,
        },
      });
    // App restart / renewal: a second session with no login audit event.
    const renewed = await exchange();
    expect(renewed.status).toBe(201);
    const renewedToken = (
      (await renewed.json()) as { data: { sessionToken: string } }
    ).data.sessionToken;
    const logoutRequest = (payload?: unknown) =>
      app.request("https://platform.test/api/v1/auth/mobile/logout", {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${renewedToken}`,
          ...(payload === undefined
            ? {}
            : { "Content-Type": "application/json" }),
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    // Without the token the renewed session cannot be traced (the 0.7 bug).
    expect((await logoutRequest()).status).toBe(403);
    expect((await logoutRequest({ apiToken: "nope" })).status).toBe(400);
    const logout = await logoutRequest({ apiToken: body.apiToken.token });
    expect(logout.status).toBe(204);
    expect((await exchange()).status).toBe(401);
  });

  it("ignores a presented token that belongs to another user", async () => {
    const other = userWith(passwordHash, {
      username: "other-user",
      email: "other-user@example.invalid",
    });
    const { app } = createApp(userWith(passwordHash), undefined, [other]);
    const mine = mobileLoginResponseSchema.parse(
      await (
        await login(app, {
          username: "mobile-user",
          password,
          deviceName: "Pixel",
          platform: "android",
        })
      ).json(),
    );
    const theirs = mobileLoginResponseSchema.parse(
      await (
        await login(app, {
          username: "other-user",
          password,
          deviceName: "Other",
          platform: "android",
        })
      ).json(),
    );
    const logout = await app.request(
      "https://platform.test/api/v1/auth/mobile/logout",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${mine.session.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ apiToken: theirs.apiToken.token }),
      },
    );
    // Falls back to my own login audit trail: my token is revoked, theirs is not.
    expect(logout.status).toBe(204);
    const theirExchange = await app.request(
      "https://platform.test/api/v1/auth/api-token-session",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${theirs.apiToken.token}`,
        },
      },
    );
    expect(theirExchange.status).toBe(201);
  });

  it("does not revoke a browser session that was not minted from a mobile token", async () => {
    const user = userWith(passwordHash);
    const { app } = createApp(user);
    const web = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({ account: user.username, password }),
    });
    expect(web.status).toBe(200);
    const cookie = web.headers.get("set-cookie") ?? "";
    const sessionToken = cookie.slice(
      cookie.indexOf("=") + 1,
      cookie.indexOf(";"),
    );
    const logout = await app.request(
      "https://platform.test/api/v1/auth/mobile/logout",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${sessionToken}`,
        },
      },
    );
    expect(logout.status).toBe(403);
    expect(apiErrorSchema.parse(await logout.json()).error.code).toBe(
      "PERMISSION_DENIED",
    );
    const profile = await app.request("https://platform.test/api/v1/profile", {
      headers: {
        Host: "platform.test",
        Authorization: `Bearer ${sessionToken}`,
      },
    });
    expect(profile.status).toBe(200);
  });

  it("binds a control ticket to the web session that created the control session", async () => {
    const user = userWith(passwordHash, {
      permissions: [...MOBILE_SCOPES],
    });
    let ownerWebSessionId = "";
    const controlSessionId = randomUUID();
    const createTicket = vi.fn(async () => undefined);
    const phase3 = new Phase3Service({
      repository: {
        featureEnabled: async () => true,
        getControlSession: async (id: string) =>
          id === controlSessionId
            ? {
                id,
                userId: user.id,
                webSessionId: ownerWebSessionId,
                status: "active",
                bindingId: "binding-1",
              }
            : null,
        createTicket,
      } as never,
      bridge: {} as never,
      controller: {} as never,
    });
    const { app, repository } = createApp(user, phase3);
    const first = mobileLoginResponseSchema.parse(
      await (
        await login(app, {
          username: user.username,
          password,
          deviceName: "Phone A",
          platform: "android",
        })
      ).json(),
    );
    const second = mobileLoginResponseSchema.parse(
      await (
        await login(app, {
          username: user.username,
          password,
          deviceName: "Phone B",
          platform: "android",
        })
      ).json(),
    );
    const owner = await repository.findSessionByTokenHash(
      hashOpaqueSecret(first.session.token),
    );
    ownerWebSessionId = owner?.session.id ?? "";
    expect(ownerWebSessionId).not.toBe("");

    const ticket = (token: string) =>
      app.request(
        `https://platform.test/api/v1/control-sessions/${controlSessionId}/ticket`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ capabilities: ["screen"] }),
        },
      );

    const issued = await ticket(first.session.token);
    expect(issued.status).toBe(201);
    const rejected = await ticket(second.session.token);
    expect(rejected.status).toBe(409);
    expect(apiErrorSchema.parse(await rejected.json()).error.code).toBe(
      "CONTROL_SESSION_NOT_ACTIVE",
    );
    expect(createTicket).toHaveBeenCalledTimes(1);
  });

  it("changes a required password with newPassword and then issues the token", async () => {
    const { app } = createApp(
      userWith(passwordHash, { passwordChangeRequired: true }),
    );
    const reused = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "Pixel",
      platform: "android",
      newPassword: password,
    });
    expect(reused.status).toBe(409);
    expect(apiErrorSchema.parse(await reused.json()).error.code).toBe(
      "PASSWORD_REUSE_FORBIDDEN",
    );
    const accepted = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "Pixel",
      platform: "android",
      newPassword: "replacement-passphrase",
    });
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    const again = await login(app, {
      username: "mobile-user",
      password: "replacement-passphrase",
      deviceName: "Pixel",
      platform: "android",
    });
    expect(again.status, await again.clone().text()).toBe(200);
    const old = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "Pixel",
      platform: "android",
    });
    expect(old.status).toBe(401);
  });

  it("tells a session from an older mobile token which scopes it is missing", async () => {
    const { app, repository } = createApp(userWith(passwordHash));
    const response = await login(app, {
      username: "mobile-user",
      password,
      deviceName: "iPhone",
      platform: "ios",
    });
    const body = mobileLoginResponseSchema.parse(await response.json());
    const session = async (token: string) => {
      const reply = await app.request(
        "https://platform.test/api/v1/auth/session",
        { headers: { Host: "platform.test", Authorization: `Bearer ${token}` } },
      );
      expect(reply.status).toBe(200);
      return ((await reply.json()) as { data: Record<string, unknown> }).data;
    };

    // A token issued now carries every mobile scope the account holds.
    expect((await session(body.session.token)).mobileScopesMissing).toEqual([]);

    const exchange = async (scopes: string[]) => {
      const token = `rdp_${randomUUID()}`;
      repository.seedApiToken(
        repository.users[0]!.id,
        hashOpaqueSecret(token),
        scopes,
      );
      const exchanged = await app.request(
        "https://platform.test/api/v1/auth/api-token-session",
        {
          method: "POST",
          headers: { Host: "platform.test", Authorization: `Bearer ${token}` },
        },
      );
      expect(exchanged.status).toBe(201);
      return ((await exchanged.json()) as { data: { sessionToken: string } })
        .data.sessionToken;
    };

    // A 0.7 token: issued with the first nine (scope v1) only.
    const old = await exchange(MOBILE_SCOPES.slice(0, 9));
    expect((await session(old)).mobileScopesMissing).toEqual(
      MOBILE_SCOPES.slice(9),
    );

    // Not a mobile token (a CLI token with a non-mobile scope): no hint.
    const cli = await exchange([
      "cloud:instance:list",
      PERMISSIONS.SYSTEM_USER_LIST,
    ]);
    expect(await session(cli)).not.toHaveProperty("mobileScopesMissing");
  });
});
