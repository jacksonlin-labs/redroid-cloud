import { MOBILE_SCOPES, PERMISSIONS } from "@redroid/shared";
import type {
  AuthContext,
  AuditEventSummary,
  CreateMenuRequest,
  CreatePermissionRequest,
  CreateRoleRequest,
  CreateUserRequest,
  LoginEventSummary,
  MenuSummary,
  NavigationItem,
  PermissionCode,
  PermissionSummary,
  Profile,
  RoleSummary,
  Session,
  UpdateMenuRequest,
  UpdateRoleRequest,
  UserSummary,
} from "@redroid/shared";

import {
  createOpaqueSecret,
  createTemporaryPassword,
  hashPassword,
  hashOpaqueSecret,
  safeHashEquals,
  verifyPassword,
} from "./crypto.js";
import { PlatformError } from "./errors.js";
import type {
  AuthenticatedActor,
  AuthUser,
  RequestEvidence,
  StoredSession,
} from "./model.js";
import type {
  AuthRepository,
  CreateMobileApiTokenRecord,
  MobileAuditRecord,
} from "./repository.js";

export const SESSION_COOKIE = "__Host-redroid_session";

export interface AuthServiceOptions {
  idleTtlMs: number;
  absoluteTtlMs: number;
  loginRateLimitWindowMs: number;
  loginRateLimitMaxAttempts: number;
  loginRateLimitBlockMs: number;
}

const stateFor = (session: StoredSession, now: Date): Session["state"] => {
  if (session.revokedAt) return "revoked";
  if (session.absoluteExpiresAt <= now) return "absolute_expired";
  if (session.idleExpiresAt <= now) return "idle_expired";
  return "active";
};

const publicSession = (
  session: StoredSession,
  user: AuthUser,
  now: Date,
): Session => ({
  id: session.id,
  state: stateFor(session, now),
  createdAt: session.createdAt.toISOString(),
  lastSeenAt: session.lastSeenAt.toISOString(),
  idleExpiresAt: session.idleExpiresAt.toISOString(),
  absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
  authzVersion: session.authzVersion,
  recentAuthenticationAt: session.recentAuthenticationAt.toISOString(),
  passwordChangeRequired: user.passwordChangeRequired,
});

const profileFor = (user: AuthUser): Profile => ({
  id: user.id,
  username: user.username,
  email: user.email,
  nickname: user.nickname,
  status: user.status,
  roles: user.roles,
  permissions: user.permissions,
  authzVersion: user.authzVersion,
});

const filterNavigation = (
  items: NavigationItem[],
  permissions: readonly PermissionCode[],
): NavigationItem[] =>
  items.flatMap((item) => {
    const children = filterNavigation(item.children, permissions);
    const allowed =
      item.permissionCode === null || permissions.includes(item.permissionCode);
    if ((!allowed || item.type === "group") && children.length === 0) return [];
    if (!allowed && item.type !== "group") return [];
    return [{ ...item, children }];
  });

export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly options: AuthServiceOptions,
  ) {}

  async login(
    account: string,
    password: string,
    previousToken: string | null,
    evidence: RequestEvidence,
    now = new Date(),
  ): Promise<{ context: AuthContext; token: string }> {
    const normalizedAccount = account.trim().toLowerCase();
    const accountRateLimitKey = hashOpaqueSecret(
      `account:${normalizedAccount}`,
    );
    const ipRateLimitKey = hashOpaqueSecret(
      `ip:${evidence.ipHash ?? "unknown"}`,
    );
    const rateLimitKeys = [accountRateLimitKey, ipRateLimitKey];
    const blockedUntil = await this.repository.consumeLoginRateLimit(
      rateLimitKeys,
      now,
      this.options.loginRateLimitWindowMs,
      this.options.loginRateLimitMaxAttempts,
      this.options.loginRateLimitBlockMs,
    );
    if (blockedUntil) {
      await this.repository.recordFailedLogin(
        hashOpaqueSecret(normalizedAccount),
        "RATE_LIMITED",
        evidence,
      );
      throw new PlatformError("RATE_LIMITED", "登录尝试过于频繁", 429, true, {
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((blockedUntil.getTime() - now.getTime()) / 1000),
        ),
      });
    }
    const user = await this.repository.findUserByAccount(account);
    const validPassword = user
      ? await verifyPassword(user.passwordHash, password)
      : false;
    if (!user || !validPassword) {
      await this.repository.recordFailedLogin(
        hashOpaqueSecret(normalizedAccount),
        "INVALID_CREDENTIALS",
        evidence,
      );
      throw new PlatformError("INVALID_CREDENTIALS", "账号或密码错误", 401);
    }
    if (user.status === "disabled" || user.status === "deleted") {
      await this.repository.recordFailedLogin(
        hashOpaqueSecret(normalizedAccount),
        "ACCOUNT_DISABLED",
        evidence,
      );
      throw new PlatformError("ACCOUNT_DISABLED", "账号不可用", 403);
    }
    if (user.status === "locked") {
      await this.repository.recordFailedLogin(
        hashOpaqueSecret(normalizedAccount),
        "ACCOUNT_LOCKED",
        evidence,
      );
      throw new PlatformError("ACCOUNT_LOCKED", "账号已锁定", 403);
    }

    await this.repository.settleSuccessfulLoginRateLimits(
      accountRateLimitKey,
      ipRateLimitKey,
      this.options.loginRateLimitMaxAttempts,
    );

    const token = createOpaqueSecret();
    const csrfToken = createOpaqueSecret();
    const absoluteExpiresAt = new Date(
      now.getTime() + this.options.absoluteTtlMs,
    );
    const idleExpiresAt = new Date(
      Math.min(
        now.getTime() + this.options.idleTtlMs,
        absoluteExpiresAt.getTime(),
      ),
    );
    const session = await this.repository.createSession({
      scopes: null,
      accountHash: hashOpaqueSecret(normalizedAccount),
      tokenHash: hashOpaqueSecret(token),
      csrfSecretHash: hashOpaqueSecret(csrfToken),
      user,
      previousTokenHash: previousToken ? hashOpaqueSecret(previousToken) : null,
      now,
      idleExpiresAt,
      absoluteExpiresAt,
      evidence,
    });
    const navigation = filterNavigation(
      await this.repository.listNavigation(),
      user.permissions,
    );
    return {
      token,
      context: {
        profile: profileFor(user),
        session: publicSession(session, user, now),
        csrfToken,
        navigation,
      },
    };
  }

  async authenticate(
    token: string | null,
    now = new Date(),
  ): Promise<AuthenticatedActor> {
    if (!token) throw new PlatformError("AUTH_REQUIRED", "需要登录", 401);
    const result = await this.repository.findSessionByTokenHash(
      hashOpaqueSecret(token),
    );
    if (!result) throw new PlatformError("AUTH_REQUIRED", "需要登录", 401);
    const state = stateFor(result.session, now);
    if (state === "revoked")
      throw new PlatformError("SESSION_REVOKED", "会话已撤销", 401);
    if (state !== "active")
      throw new PlatformError("SESSION_EXPIRED", "会话已过期", 401);
    if (result.user.status !== "active")
      throw new PlatformError("SESSION_REVOKED", "账号不可用", 401);
    if (result.session.authzVersion !== result.user.authzVersion) {
      throw new PlatformError("SESSION_REVOKED", "授权已变更，请重新登录", 401);
    }
    const idleExpiresAt = new Date(
      Math.min(
        now.getTime() + this.options.idleTtlMs,
        result.session.absoluteExpiresAt.getTime(),
      ),
    );
    await this.repository.touchSession(result.session.id, now, idleExpiresAt);
    result.session.lastSeenAt = now;
    result.session.idleExpiresAt = idleExpiresAt;
    // A scoped session never gains permissions its token did not carry, even
    // if the user is granted more later. The intersection, not the token's
    // list, is what applies: a scope whose permission was revoked from the
    // user must stop working too.
    const scopes = result.session.scopes;
    const user = scopes
      ? {
          ...result.user,
          permissions: result.user.permissions.filter((permission) =>
            scopes.includes(permission),
          ),
        }
      : result.user;
    const missing = scopes
      ? mobileScopesMissing(result.user.permissions, scopes)
      : undefined;
    return {
      user,
      storedSession: result.session,
      session: publicSession(result.session, result.user, now),
      profile: profileFor(user),
      ...(missing ? { mobileScopesMissing: missing } : {}),
      navigation: filterNavigation(
        await this.repository.listNavigation(),
        user.permissions,
      ),
    };
  }

  /**
   * Exchanges an API token for an ordinary session, capped at the token's
   * scopes. It mints a real `web_sessions` row on purpose: control sessions
   * carry a foreign key to one, and reusing the session machinery means
   * revocation, idle timeout and `authzVersion` invalidation all apply to a
   * CLI exactly as they do to a browser.
   */
  async exchangeApiToken(
    token: string,
    evidence: RequestEvidence,
    now = new Date(),
  ): Promise<{ token: string; context: AuthContext }> {
    const found = await this.repository.findUserByApiTokenHash(
      hashOpaqueSecret(token),
      now,
    );
    if (!found)
      throw new PlatformError("AUTH_REQUIRED", "API token 无效或已过期", 401);
    if (found.user.status !== "active")
      throw new PlatformError("SESSION_REVOKED", "账号不可用", 401);
    const sessionToken = createOpaqueSecret();
    const csrfToken = createOpaqueSecret();
    const absoluteExpiresAt = new Date(
      now.getTime() + this.options.absoluteTtlMs,
    );
    const idleExpiresAt = new Date(
      Math.min(
        now.getTime() + this.options.idleTtlMs,
        absoluteExpiresAt.getTime(),
      ),
    );
    const session = await this.repository.createSession({
      accountHash: hashOpaqueSecret(found.user.username),
      tokenHash: hashOpaqueSecret(sessionToken),
      csrfSecretHash: hashOpaqueSecret(csrfToken),
      user: found.user,
      scopes: found.scopes,
      previousTokenHash: null,
      now,
      idleExpiresAt,
      absoluteExpiresAt,
      evidence,
    });
    const scoped = {
      ...found.user,
      permissions: found.user.permissions.filter((permission) =>
        found.scopes.includes(permission),
      ),
    };
    return {
      token: sessionToken,
      context: {
        profile: profileFor(scoped),
        session: publicSession(session, scoped, now),
        csrfToken,
        navigation: filterNavigation(
          await this.repository.listNavigation(),
          scoped.permissions,
        ),
      },
    };
  }

  /**
   * Mints a real `web_sessions` row for an already-known user.
   *
   * Control tickets are tied to `storedSession.id`. The automation worker has
   * no browser cookie, so it has to create the same kind of session an API
   * token exchange would, then acquireControl as that actor — never as system.
   */
  async createActorForUser(
    userId: string,
    evidence: RequestEvidence,
    now = new Date(),
  ): Promise<{ actor: AuthenticatedActor; sessionToken: string }> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.status !== "active")
      throw new PlatformError("SESSION_REVOKED", "账号不可用", 401);
    const sessionToken = createOpaqueSecret();
    const csrfToken = createOpaqueSecret();
    const absoluteExpiresAt = new Date(
      now.getTime() + this.options.absoluteTtlMs,
    );
    const idleExpiresAt = new Date(
      Math.min(
        now.getTime() + this.options.idleTtlMs,
        absoluteExpiresAt.getTime(),
      ),
    );
    const session = await this.repository.createSession({
      accountHash: hashOpaqueSecret(user.username),
      tokenHash: hashOpaqueSecret(sessionToken),
      csrfSecretHash: hashOpaqueSecret(csrfToken),
      user,
      scopes: null,
      previousTokenHash: null,
      now,
      idleExpiresAt,
      absoluteExpiresAt,
      evidence,
    });
    return {
      sessionToken,
      actor: {
        user,
        storedSession: session,
        session: publicSession(session, user, now),
        profile: profileFor(user),
        navigation: filterNavigation(
          await this.repository.listNavigation(),
          user.permissions,
        ),
      },
    };
  }

  verifyCsrf(actor: AuthenticatedActor, token: string | null): void {
    if (
      !token ||
      !safeHashEquals(
        hashOpaqueSecret(token),
        actor.storedSession.csrfSecretHash,
      )
    ) {
      throw new PlatformError("CSRF_INVALID", "CSRF 校验失败", 403);
    }
  }

  async refreshContext(actor: AuthenticatedActor): Promise<AuthContext> {
    const csrfToken = createOpaqueSecret();
    actor.storedSession.csrfSecretHash = hashOpaqueSecret(csrfToken);
    await this.repository.updateCsrfSecret(
      actor.storedSession.id,
      actor.storedSession.csrfSecretHash,
    );
    return {
      profile: actor.profile,
      session: actor.session,
      csrfToken,
      navigation: actor.navigation,
      ...(actor.mobileScopesMissing
        ? { mobileScopesMissing: actor.mobileScopesMissing }
        : {}),
    };
  }

  requirePermission(
    actor: AuthenticatedActor,
    permission: PermissionCode,
  ): void {
    if (!actor.user.permissions.includes(permission)) {
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有执行此操作的权限",
        403,
        false,
        { permission },
      );
    }
  }

  requirePasswordChanged(actor: AuthenticatedActor): void {
    if (actor.user.passwordChangeRequired)
      throw new PlatformError(
        "STEP_UP_REQUIRED",
        "必须先修改临时密码",
        403,
        false,
        { passwordChangeRequired: true },
      );
  }

  async applyRequiredPasswordChange(
    userId: string,
    currentPassword: string,
    newPassword: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const user = await this.repository.findUserById(userId);
    if (!user) throw new PlatformError("AUTH_REQUIRED", "需要登录", 401);
    if (!(await verifyPassword(user.passwordHash, currentPassword)))
      throw new PlatformError(
        "CURRENT_PASSWORD_INVALID",
        "当前密码不正确",
        400,
      );
    if (await verifyPassword(user.passwordHash, newPassword))
      throw new PlatformError(
        "PASSWORD_REUSE_FORBIDDEN",
        "新密码不能与当前密码相同",
        409,
      );
    await this.repository.changePassword(
      user,
      await hashPassword(newPassword),
      evidence,
    );
  }

  /** Pair failures share the login IP bucket and the same 5-attempt lock. */
  async consumeIpLoginAttempt(
    evidence: RequestEvidence,
    now = new Date(),
  ): Promise<void> {
    const ipRateLimitKey = hashOpaqueSecret(
      `ip:${evidence.ipHash ?? "unknown"}`,
    );
    const blockedUntil = await this.repository.consumeLoginRateLimit(
      [ipRateLimitKey],
      now,
      this.options.loginRateLimitWindowMs,
      this.options.loginRateLimitMaxAttempts,
      this.options.loginRateLimitBlockMs,
    );
    if (!blockedUntil) return;
    throw new PlatformError("RATE_LIMITED", "登录尝试过于频繁", 429, true, {
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((blockedUntil.getTime() - now.getTime()) / 1000),
      ),
    });
  }

  async settleIpLoginAttempt(evidence: RequestEvidence): Promise<void> {
    await this.repository.settleSuccessfulLoginRateLimits(
      hashOpaqueSecret("pair:settled"),
      hashOpaqueSecret(`ip:${evidence.ipHash ?? "unknown"}`),
      this.options.loginRateLimitMaxAttempts,
    );
  }

  async changePassword(
    actor: AuthenticatedActor,
    currentPassword: string,
    newPassword: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    if (!(await verifyPassword(actor.user.passwordHash, currentPassword)))
      throw new PlatformError(
        "CURRENT_PASSWORD_INVALID",
        "当前密码不正确",
        400,
      );
    if (await verifyPassword(actor.user.passwordHash, newPassword))
      throw new PlatformError(
        "PASSWORD_REUSE_FORBIDDEN",
        "新密码不能与当前密码相同",
        409,
      );
    await this.repository.changePassword(
      actor.user,
      await hashPassword(newPassword),
      evidence,
    );
  }

  async listUsers(actor: AuthenticatedActor): Promise<UserSummary[]> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_LIST);
    return this.repository.listUsers();
  }

  async createUser(
    actor: AuthenticatedActor,
    input: CreateUserRequest,
    evidence: RequestEvidence,
  ): Promise<UserSummary> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_CREATE);
    if (input.roleIds.length)
      this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_ASSIGN_ROLE);
    try {
      return await this.repository.createUser(
        actor.user,
        {
          username: input.username,
          email: input.email,
          nickname: input.nickname,
          roleIds: input.roleIds,
          passwordHash: await hashPassword(input.password),
        },
        evidence,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "USER_ALREADY_EXISTS")
        throw new PlatformError("USER_ALREADY_EXISTS", "账号或邮箱已存在", 409);
      if (error instanceof Error && error.message === "ROLE_NOT_FOUND")
        throw new PlatformError("VALIDATION_FAILED", "角色不存在或不可用", 400);
      throw error;
    }
  }

  async resetUserPassword(
    actor: AuthenticatedActor,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<string> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_RESET_PASSWORD);
    const temporaryPassword = createTemporaryPassword();
    try {
      await this.repository.resetUserPassword(
        actor.user,
        userId,
        await hashPassword(temporaryPassword),
        reason,
        evidence,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "USER_NOT_FOUND")
        throw new PlatformError("USER_NOT_FOUND", "用户不存在", 404);
      throw error;
    }
    return temporaryPassword;
  }

  async disableUser(
    actor: AuthenticatedActor,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_DISABLE);
    if (actor.user.id === userId)
      throw new PlatformError(
        "USER_SELF_DISABLE_FORBIDDEN",
        "不能禁用当前账号",
        409,
      );
    try {
      await this.repository.disableUser(actor.user, userId, reason, evidence);
    } catch (error) {
      if (error instanceof Error && error.message === "USER_NOT_FOUND")
        throw new PlatformError("USER_NOT_FOUND", "用户不存在", 404);
      if (
        error instanceof Error &&
        error.message === "LAST_SUPER_ADMIN_REQUIRED"
      )
        throw new PlatformError(
          "LAST_SUPER_ADMIN_REQUIRED",
          "必须保留至少一个可用的超级管理员",
          409,
        );
      throw error;
    }
  }

  async enableUser(
    actor: AuthenticatedActor,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_UPDATE);
    try {
      await this.repository.enableUser(actor.user, userId, reason, evidence);
    } catch (error) {
      if (error instanceof Error && error.message === "USER_NOT_FOUND")
        throw new PlatformError("USER_NOT_FOUND", "用户不存在", 404);
      if (error instanceof Error && error.message === "USER_DELETED")
        throw new PlatformError("USER_DELETED", "已删除用户不能重新启用", 409);
      throw error;
    }
  }

  async deleteUser(
    actor: AuthenticatedActor,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_DELETE);
    if (actor.user.id === userId)
      throw new PlatformError(
        "USER_SELF_DELETE_FORBIDDEN",
        "不能删除当前账号",
        409,
      );
    try {
      await this.repository.deleteUser(actor.user, userId, reason, evidence);
    } catch (error) {
      if (error instanceof Error && error.message === "USER_NOT_FOUND")
        throw new PlatformError("USER_NOT_FOUND", "用户不存在", 404);
      if (
        error instanceof Error &&
        error.message === "LAST_SUPER_ADMIN_REQUIRED"
      )
        throw new PlatformError(
          "LAST_SUPER_ADMIN_REQUIRED",
          "必须保留至少一个可用的超级管理员",
          409,
        );
      throw error;
    }
  }

  async assignUserRoles(
    actor: AuthenticatedActor,
    userId: string,
    roleIds: string[],
    evidence: RequestEvidence,
  ): Promise<void> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_USER_ASSIGN_ROLE);
    try {
      await this.repository.assignUserRoles(
        actor.user,
        userId,
        roleIds,
        evidence,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "USER_NOT_FOUND")
        throw new PlatformError("USER_NOT_FOUND", "用户不存在", 404);
      if (error instanceof Error && error.message === "ROLE_NOT_FOUND")
        throw new PlatformError("VALIDATION_FAILED", "角色不存在或不可用", 400);
      if (
        error instanceof Error &&
        error.message === "LAST_SUPER_ADMIN_REQUIRED"
      )
        throw new PlatformError(
          "LAST_SUPER_ADMIN_REQUIRED",
          "必须保留至少一个可用的超级管理员",
          409,
        );
      throw error;
    }
  }

  async listRoles(actor: AuthenticatedActor): Promise<RoleSummary[]> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_ROLE_LIST);
    return this.repository.listRoles();
  }

  async listPermissions(
    actor: AuthenticatedActor,
  ): Promise<PermissionSummary[]> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_ROLE_LIST);
    return this.repository.listPermissions();
  }

  async createPermission(
    actor: AuthenticatedActor,
    input: CreatePermissionRequest,
    evidence: RequestEvidence,
  ): Promise<PermissionSummary> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_MENU_CREATE);
    try {
      return await this.repository.createPermission(
        actor.user,
        input,
        evidence,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "PERMISSION_ALREADY_EXISTS"
      )
        throw new PlatformError(
          "PERMISSION_ALREADY_EXISTS",
          "权限编码已存在",
          409,
        );
      throw error;
    }
  }

  async createRole(
    actor: AuthenticatedActor,
    input: CreateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_ROLE_CREATE);
    if (input.permissionCodes.length)
      this.requirePermission(actor, PERMISSIONS.SYSTEM_ROLE_ASSIGN_PERMISSION);
    try {
      return await this.repository.createRole(actor.user, input, evidence);
    } catch (error) {
      if (error instanceof Error && error.message === "ROLE_ALREADY_EXISTS")
        throw new PlatformError("ROLE_ALREADY_EXISTS", "角色编码已存在", 409);
      if (error instanceof Error && error.message === "ROLE_PERMISSION_UNKNOWN")
        throw new PlatformError("VALIDATION_FAILED", "权限码不存在", 400);
      throw error;
    }
  }

  async updateRole(
    actor: AuthenticatedActor,
    roleId: string,
    update: UpdateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_ROLE_UPDATE);
    if (update.permissionCodes !== undefined)
      this.requirePermission(actor, PERMISSIONS.SYSTEM_ROLE_ASSIGN_PERMISSION);
    try {
      return await this.repository.updateRole(
        actor.user,
        roleId,
        update,
        evidence,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "ROLE_NOT_FOUND")
        throw new PlatformError("ROLE_NOT_FOUND", "角色不存在", 404);
      if (error instanceof Error && error.message === "ROLE_PROTECTED")
        throw new PlatformError(
          "ROLE_PROTECTED",
          "受保护角色不可这样修改",
          409,
        );
      if (error instanceof Error && error.message === "ROLE_PERMISSION_UNKNOWN")
        throw new PlatformError("VALIDATION_FAILED", "权限码不存在", 400);
      throw error;
    }
  }

  async listMenus(actor: AuthenticatedActor): Promise<MenuSummary[]> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_MENU_LIST);
    return this.repository.listMenus();
  }

  async createMenu(
    actor: AuthenticatedActor,
    input: CreateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_MENU_CREATE);
    try {
      return await this.repository.createMenu(actor.user, input, evidence);
    } catch (error) {
      if (error instanceof Error && error.message === "MENU_PARENT_INVALID")
        throw new PlatformError(
          "MENU_PARENT_INVALID",
          "父菜单不存在或不是菜单分组",
          400,
        );
      throw error;
    }
  }

  async listAuditEvents(
    actor: AuthenticatedActor,
  ): Promise<AuditEventSummary[]> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_AUDIT_LIST);
    return this.repository.listAuditEvents();
  }

  async listLoginEvents(
    actor: AuthenticatedActor,
  ): Promise<LoginEventSummary[]> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_LOGIN_LOG_LIST);
    return this.repository.listLoginEvents();
  }

  async updateMenu(
    actor: AuthenticatedActor,
    menuId: string,
    update: UpdateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary> {
    this.requirePasswordChanged(actor);
    this.requirePermission(actor, PERMISSIONS.SYSTEM_MENU_UPDATE);
    try {
      return await this.repository.updateMenu(
        actor.user,
        menuId,
        update,
        evidence,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "MENU_NOT_FOUND")
        throw new PlatformError("MENU_NOT_FOUND", "菜单不存在", 404);
      if (error instanceof Error && error.message === "MENU_PARENT_INVALID")
        throw new PlatformError(
          "MENU_PARENT_INVALID",
          "父菜单不存在或不是菜单分组",
          400,
        );
      if (error instanceof Error && error.message === "MENU_CYCLE_INVALID")
        throw new PlatformError(
          "MENU_CYCLE_INVALID",
          "父菜单不能是当前菜单或其后代",
          409,
        );
      if (error instanceof Error && error.message === "MENU_PATH_INVALID")
        throw new PlatformError(
          "MENU_PATH_INVALID",
          "菜单类型与路径不匹配",
          400,
        );
      if (error instanceof Error && error.message === "MENU_CHILDREN_PRESENT")
        throw new PlatformError(
          "MENU_CHILDREN_PRESENT",
          "含子菜单的分组不能改为页面或外链",
          409,
        );
      throw error;
    }
  }

  cleanupSessions(now = new Date(), retentionMs = 30 * 24 * 60 * 60_000) {
    return this.repository.cleanupSessions(
      new Date(now.getTime() - retentionMs),
    );
  }

  async logout(
    actor: AuthenticatedActor,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.repository.revokeSession(
      actor.storedSession,
      "logout",
      actor.user.username,
      evidence,
    );
  }

  createMobileApiToken(
    input: CreateMobileApiTokenRecord,
  ): Promise<{ id: string }> {
    return this.repository.createMobileApiToken(input);
  }

  revokeMobileApiToken(tokenId: string): Promise<void> {
    return this.repository.revokeMobileApiToken(tokenId);
  }

  findMobileApiToken(
    tokenId: string,
  ): Promise<{ id: string; userId: string; name: string } | null> {
    return this.repository.findMobileApiToken(tokenId);
  }

  /** The live API token behind a raw `rdp_` secret, or null. */
  async findLiveApiToken(
    token: string,
    now = new Date(),
  ): Promise<{ tokenId: string; userId: string } | null> {
    const found = await this.repository.findUserByApiTokenHash(
      hashOpaqueSecret(token),
      now,
    );
    return found ? { tokenId: found.tokenId, userId: found.user.id } : null;
  }

  recordMobileAudit(input: MobileAuditRecord): Promise<void> {
    return this.repository.recordMobileAudit(input);
  }

  findMobileLoginApiTokenId(sessionId: string): Promise<string | null> {
    return this.repository.findMobileLoginApiTokenId(sessionId);
  }

  findUserById(userId: string) {
    return this.repository.findUserById(userId);
  }

  listMobileDevices(userId: string) {
    return this.repository.listMobileDevices(userId);
  }

  listMobileSessionIds(tokenId: string): Promise<string[]> {
    return this.repository.listMobileSessionIds(tokenId);
  }

  revokeSessionById(
    sessionId: string,
    reason: string,
    actorLabel: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    return this.repository.revokeSessionById(
      sessionId,
      reason,
      actorLabel,
      evidence,
    );
  }

  /**
   * Drops the interactive session `login()` just minted. Mobile login uses
   * that call for the password, lockout, and rate-limit checks, then returns
   * only the session exchanged from the API token.
   */
  async discardIssuedSession(
    token: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    try {
      const actor = await this.authenticate(token);
      await this.logout(actor, evidence);
    } catch (error) {
      if (
        error instanceof PlatformError &&
        (error.code === "AUTH_REQUIRED" ||
          error.code === "SESSION_REVOKED" ||
          error.code === "SESSION_EXPIRED")
      )
        return;
      throw error;
    }
  }
}

const MOBILE_SCOPE_SET: ReadonlySet<string> = new Set(MOBILE_SCOPES);

/**
 * For a session minted from a mobile token (every scope is a mobile scope):
 * the mobile scopes the account holds now that the token lacks. Undefined
 * for other scoped tokens, so a CLI token never reads as outdated.
 */
export function mobileScopesMissing(
  permissions: readonly string[],
  scopes: readonly string[],
): string[] | undefined {
  if (!scopes.every((scope) => MOBILE_SCOPE_SET.has(scope))) return undefined;
  return MOBILE_SCOPES.filter(
    (scope) => permissions.includes(scope) && !scopes.includes(scope),
  );
}
