import { randomUUID } from "node:crypto";

import {
  ALL_PERMISSION_CODES,
  type CreateMenuRequest,
  type CreatePermissionRequest,
  type CreateRoleRequest,
  type CreateUserRequest,
  type MenuSummary,
  type AuditEventSummary,
  type LoginEventSummary,
  type NavigationItem,
  type PermissionSummary,
  type RoleSummary,
  type UpdateMenuRequest,
  type UpdateRoleRequest,
  type UserSummary,
} from "@redroid/shared";
import type { AuthUser, RequestEvidence, StoredSession } from "./model.js";
import type {
  AuthRepository,
  CreateMobileApiTokenRecord,
  CreateSessionRecord,
  MobileAuditRecord,
} from "./repository.js";
import type {
  ControllerMutationFinish,
  ControllerMutationStart,
  ControllerMutationStartResult,
} from "../operations.js";

export class MemoryAuthRepository implements AuthRepository {
  readonly sessions = new Map<string, StoredSession>();
  readonly failedLogins: Array<{ accountHash: string; errorCode: string }> = [];
  readonly loginEvents: LoginEventSummary[] = [];
  readonly audits: Array<{
    action: string;
    actorId: string;
    correlationId: string;
    targetId?: string;
    metadata?: Record<string, unknown>;
  }> = [];
  readonly mobileApiTokens: Array<{
    id: string;
    userId: string;
    name: string;
    scopes: string[];
    expiresAt: Date;
    revokedAt: Date | null;
    createdAt: Date;
    lastUsedAt: Date | null;
  }> = [];
  readonly rateLimits = new Map<
    string,
    { windowStartedAt: Date; attempts: number; blockedUntil: Date | null }
  >();
  readonly controllerMutations = new Map<
    string,
    {
      requestHash: string;
      status: "pending" | "succeeded" | "failed";
      response?: unknown;
      errorCode?: string;
    }
  >();
  readonly roles: RoleSummary[] = [];
  readonly permissions: PermissionSummary[] = ALL_PERMISSION_CODES.map(
    (code) => ({
      id: randomUUID(),
      code,
      name: code,
      description: null,
      protected: true,
    }),
  );
  readonly menus: MenuSummary[] = [];
  private readonly apiTokens = new Map<
    string,
    {
      tokenId: string;
      userId: string;
      scopes: string[];
      name: string;
      expiresAt: Date | null;
      revokedAt: Date | null;
    }
  >();

  constructor(
    readonly users: AuthUser[],
    readonly navigation: NavigationItem[],
  ) {}

  seedApiToken(userId: string, tokenHash: string, scopes: string[]): string {
    const tokenId = randomUUID();
    this.apiTokens.set(tokenHash, {
      tokenId,
      userId,
      scopes,
      name: "seed",
      expiresAt: null,
      revokedAt: null,
    });
    return tokenId;
  }

  async findUserById(id: string): Promise<AuthUser | null> {
    return this.users.find((user) => user.id === id) ?? null;
  }

  async findUserByAccount(account: string): Promise<AuthUser | null> {
    const normalized = account.toLowerCase();
    return (
      this.users.find(
        (user) =>
          user.username.toLowerCase() === normalized ||
          user.email.toLowerCase() === normalized,
      ) ?? null
    );
  }

  async findSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: StoredSession; user: AuthUser } | null> {
    const session = [...this.sessions.values()].find(
      (candidate) => candidate.tokenHash === tokenHash,
    );
    if (!session) return null;
    const user = this.users.find(
      (candidate) => candidate.id === session.userId,
    );
    return user ? { session: { ...session }, user } : null;
  }

  async findUserByApiTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<{
    user: AuthUser;
    tokenId: string;
    scopes: string[];
  } | null> {
    const token = this.apiTokens.get(tokenHash);
    if (!token || token.revokedAt) return null;
    if (token.expiresAt && token.expiresAt <= now) return null;
    const listed = this.mobileApiTokens.find(
      (candidate) => candidate.id === token.tokenId,
    );
    if (listed) listed.lastUsedAt = now;
    const user = this.users.find((candidate) => candidate.id === token.userId);
    if (!user || user.status !== "active") return null;
    return { user, tokenId: token.tokenId, scopes: [...token.scopes] };
  }

  async createMobileApiToken(
    input: CreateMobileApiTokenRecord,
  ): Promise<{ id: string }> {
    const id = randomUUID();
    const record = {
      id,
      userId: input.userId,
      name: input.name,
      scopes: [...input.scopes],
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: new Date(),
      lastUsedAt: null,
    };
    this.mobileApiTokens.push(record);
    this.apiTokens.set(input.tokenHash, {
      tokenId: id,
      userId: input.userId,
      scopes: record.scopes,
      name: input.name,
      expiresAt: input.expiresAt,
      revokedAt: null,
    });
    return { id };
  }

  async revokeMobileApiToken(tokenId: string): Promise<void> {
    const revokedAt = new Date();
    for (const token of this.apiTokens.values()) {
      if (token.tokenId === tokenId) token.revokedAt = revokedAt;
    }
    const listed = this.mobileApiTokens.find((token) => token.id === tokenId);
    if (listed) listed.revokedAt = revokedAt;
  }

  async findMobileApiToken(
    tokenId: string,
  ): Promise<{ id: string; userId: string; name: string } | null> {
    for (const token of this.apiTokens.values()) {
      if (token.tokenId === tokenId)
        return { id: token.tokenId, userId: token.userId, name: token.name };
    }
    return null;
  }

  async recordMobileAudit(input: MobileAuditRecord): Promise<void> {
    this.audits.push({
      action: input.action,
      actorId: input.userId,
      correlationId: input.evidence.correlationId,
      targetId: input.sessionId,
      metadata: { ...input.metadata },
    });
  }

  async findMobileLoginApiTokenId(sessionId: string): Promise<string | null> {
    for (let index = this.audits.length - 1; index >= 0; index -= 1) {
      const audit = this.audits[index];
      if (
        !audit ||
        (audit.action !== "auth.mobile.login" &&
          audit.action !== "auth.mobile.pair") ||
        audit.targetId !== sessionId
      )
        continue;
      return typeof audit.metadata?.apiTokenId === "string"
        ? audit.metadata.apiTokenId
        : null;
    }
    return null;
  }

  async listMobileDevices(userId: string) {
    return this.mobileApiTokens
      .filter((token) => token.userId === userId && !token.revokedAt)
      .map((token) => ({
        id: token.id,
        name: token.name,
        createdAt: token.createdAt,
        lastUsedAt: token.lastUsedAt,
        expiresAt: token.expiresAt,
      }));
  }

  async listMobileSessionIds(tokenId: string): Promise<string[]> {
    const ids: string[] = [];
    for (const audit of this.audits) {
      if (
        audit.action !== "auth.mobile.login" &&
        audit.action !== "auth.mobile.pair"
      )
        continue;
      if (audit.metadata?.apiTokenId !== tokenId || !audit.targetId) continue;
      ids.push(audit.targetId);
    }
    return ids;
  }

  async revokeSessionById(
    sessionId: string,
    reason: string,
    actorLabel: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    await this.revokeSession(session, reason, actorLabel, evidence);
  }

  async createSession(record: CreateSessionRecord): Promise<StoredSession> {
    if (record.previousTokenHash) {
      for (const session of this.sessions.values()) {
        if (
          session.tokenHash === record.previousTokenHash &&
          !session.revokedAt
        ) {
          session.revokedAt = record.now;
          session.revokeReason = "login_rotation";
        }
      }
    }
    const session: StoredSession = {
      id: randomUUID(),
      tokenHash: record.tokenHash,
      csrfSecretHash: record.csrfSecretHash,
      scopes: record.scopes,
      userId: record.user.id,
      authzVersion: record.user.authzVersion,
      recentAuthenticationAt: record.now,
      createdAt: record.now,
      lastSeenAt: record.now,
      idleExpiresAt: record.idleExpiresAt,
      absoluteExpiresAt: record.absoluteExpiresAt,
      revokedAt: null,
      revokeReason: null,
    };
    this.sessions.set(session.id, session);
    this.audits.push({
      action: "auth.login",
      actorId: record.user.id,
      correlationId: record.evidence.correlationId,
    });
    this.loginEvents.unshift({
      id: this.loginEvents.length + 1,
      occurredAt: record.now.toISOString(),
      userLabel: record.user.username,
      result: "succeeded",
      errorCode: null,
      requestId: record.evidence.requestId,
      correlationId: record.evidence.correlationId,
      userAgentSummary: record.evidence.userAgentSummary,
    });
    return { ...session };
  }

  async recordFailedLogin(
    accountHash: string,
    errorCode: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    this.failedLogins.push({ accountHash, errorCode });
    this.loginEvents.unshift({
      id: this.loginEvents.length + 1,
      occurredAt: new Date().toISOString(),
      userLabel: null,
      result: "failed",
      errorCode,
      requestId: evidence.requestId,
      correlationId: evidence.correlationId,
      userAgentSummary: evidence.userAgentSummary,
    });
  }

  async consumeLoginRateLimit(
    keyHashes: readonly string[],
    now: Date,
    windowMs: number,
    maxAttempts: number,
    blockMs: number,
  ): Promise<Date | null> {
    let latestBlock: Date | null = null;
    for (const keyHash of keyHashes) {
      const existing = this.rateLimits.get(keyHash);
      if (existing?.blockedUntil && existing.blockedUntil > now) {
        if (!latestBlock || existing.blockedUntil > latestBlock)
          latestBlock = existing.blockedUntil;
        continue;
      }
      const withinWindow =
        existing &&
        now.getTime() - existing.windowStartedAt.getTime() < windowMs;
      const attempts = withinWindow ? existing.attempts + 1 : 1;
      const blockedUntil =
        attempts > maxAttempts ? new Date(now.getTime() + blockMs) : null;
      this.rateLimits.set(keyHash, {
        windowStartedAt: withinWindow ? existing.windowStartedAt : now,
        attempts,
        blockedUntil,
      });
      if (blockedUntil && (!latestBlock || blockedUntil > latestBlock))
        latestBlock = blockedUntil;
    }
    return latestBlock;
  }

  async settleSuccessfulLoginRateLimits(
    accountKeyHash: string,
    ipKeyHash: string,
    maxAttempts: number,
  ): Promise<void> {
    this.rateLimits.delete(accountKeyHash);
    const ipLimit = this.rateLimits.get(ipKeyHash);
    if (!ipLimit) return;
    const attempts = ipLimit.attempts - 1;
    if (attempts < 1) {
      this.rateLimits.delete(ipKeyHash);
      return;
    }
    ipLimit.attempts = attempts;
    if (attempts <= maxAttempts) ipLimit.blockedUntil = null;
  }

  async touchSession(
    id: string,
    lastSeenAt: Date,
    idleExpiresAt: Date,
  ): Promise<void> {
    const session = this.sessions.get(id);
    if (session) {
      session.lastSeenAt = lastSeenAt;
      session.idleExpiresAt = idleExpiresAt;
    }
  }

  async updateCsrfSecret(id: string, csrfSecretHash: string): Promise<void> {
    const session = this.sessions.get(id);
    if (session) session.csrfSecretHash = csrfSecretHash;
  }

  async revokeSession(
    session: StoredSession,
    reason: string,
    _actorLabel: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const stored = this.sessions.get(session.id);
    if (!stored || stored.revokedAt) return;
    stored.revokedAt = new Date();
    stored.revokeReason = reason;
    this.audits.push({
      action: "auth.logout",
      actorId: stored.userId,
      correlationId: evidence.correlationId,
    });
  }

  async listNavigation(): Promise<NavigationItem[]> {
    return structuredClone(this.navigation);
  }

  async changePassword(
    user: AuthUser,
    passwordHash: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    user.passwordHash = passwordHash;
    user.passwordChangeRequired = false;
    user.authzVersion += 1;
    for (const session of this.sessions.values())
      if (session.userId === user.id && !session.revokedAt) {
        session.revokedAt = new Date();
        session.revokeReason = "password_changed";
      }
    this.audits.push({
      action: "auth.password.changed",
      actorId: user.id,
      correlationId: evidence.correlationId,
    });
  }

  async listUsers(): Promise<UserSummary[]> {
    return this.users.map((user) => ({
      id: user.id,
      username: user.username,
      email: user.email,
      nickname: user.nickname,
      status: user.status,
      authzVersion: user.authzVersion,
      passwordChangeRequired: user.passwordChangeRequired,
      roles: [...user.roles],
    }));
  }

  async createUser(
    actor: AuthUser,
    input: Omit<CreateUserRequest, "password"> & { passwordHash: string },
    evidence: RequestEvidence,
  ): Promise<UserSummary> {
    const normalizedUsername = input.username.toLowerCase();
    const normalizedEmail = input.email.toLowerCase();
    if (
      this.users.some(
        (candidate) =>
          candidate.username.toLowerCase() === normalizedUsername ||
          candidate.email.toLowerCase() === normalizedEmail,
      )
    )
      throw new Error("USER_ALREADY_EXISTS");
    const selected = this.roles.filter(
      (role) => input.roleIds.includes(role.id) && role.status === "active",
    );
    if (selected.length !== new Set(input.roleIds).size)
      throw new Error("ROLE_NOT_FOUND");
    const user: AuthUser = {
      id: randomUUID(),
      username: input.username,
      email: input.email,
      nickname: input.nickname ?? null,
      passwordHash: input.passwordHash,
      status: "active",
      authzVersion: 1,
      passwordChangeRequired: false,
      roles: selected.map((role) => role.code),
      permissions: [
        ...new Set(selected.flatMap((role) => role.permissionCodes)),
      ],
    };
    this.users.push(user);
    this.audits.push({
      action: "system.user.created",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
    return (await this.listUsers()).find(({ id }) => id === user.id)!;
  }

  async resetUserPassword(
    actor: AuthUser,
    userId: string,
    passwordHash: string,
    _reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const user = this.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error("USER_NOT_FOUND");
    user.passwordHash = passwordHash;
    user.passwordChangeRequired = true;
    user.authzVersion += 1;
    for (const session of this.sessions.values())
      if (session.userId === userId && !session.revokedAt) {
        session.revokedAt = new Date();
        session.revokeReason = "password_reset";
      }
    this.audits.push({
      action: "system.user.password-reset",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
  }

  async disableUser(
    actor: AuthUser,
    userId: string,
    _reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const user = this.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error("USER_NOT_FOUND");
    if (
      user.status === "active" &&
      user.roles.includes("super_admin") &&
      this.users.filter(
        (candidate) =>
          candidate.status === "active" &&
          candidate.roles.includes("super_admin"),
      ).length <= 1
    )
      throw new Error("LAST_SUPER_ADMIN_REQUIRED");
    user.status = "disabled";
    user.authzVersion += 1;
    for (const session of this.sessions.values())
      if (session.userId === userId && !session.revokedAt) {
        session.revokedAt = new Date();
        session.revokeReason = "user_disabled";
      }
    this.audits.push({
      action: "system.user.disabled",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
  }

  async enableUser(
    actor: AuthUser,
    userId: string,
    _reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const user = this.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error("USER_NOT_FOUND");
    if (user.status === "deleted") throw new Error("USER_DELETED");
    user.status = "active";
    user.authzVersion += 1;
    this.audits.push({
      action: "system.user.enabled",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
  }

  async deleteUser(
    actor: AuthUser,
    userId: string,
    _reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const user = this.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error("USER_NOT_FOUND");
    if (
      user.status === "active" &&
      user.roles.includes("super_admin") &&
      this.users.filter(
        (candidate) =>
          candidate.id !== userId &&
          candidate.status === "active" &&
          candidate.roles.includes("super_admin"),
      ).length < 1
    )
      throw new Error("LAST_SUPER_ADMIN_REQUIRED");
    user.status = "deleted";
    user.roles = [];
    user.authzVersion += 1;
    for (const session of this.sessions.values())
      if (session.userId === userId && !session.revokedAt) {
        session.revokedAt = new Date();
        session.revokeReason = "user_deleted";
      }
    this.audits.push({
      action: "system.user.deleted",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
  }

  async assignUserRoles(
    actor: AuthUser,
    userId: string,
    roleIds: string[],
    evidence: RequestEvidence,
  ): Promise<void> {
    const user = this.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error("USER_NOT_FOUND");
    const selected = this.roles.filter(
      (role) => roleIds.includes(role.id) && role.status === "active",
    );
    if (selected.length !== new Set(roleIds).size)
      throw new Error("ROLE_NOT_FOUND");
    if (
      user.status === "active" &&
      user.roles.includes("super_admin") &&
      !selected.some((role) => role.code === "super_admin") &&
      this.users.filter(
        (candidate) =>
          candidate.id !== userId &&
          candidate.status === "active" &&
          candidate.roles.includes("super_admin"),
      ).length < 1
    )
      throw new Error("LAST_SUPER_ADMIN_REQUIRED");
    user.roles = selected.map((role) => role.code);
    user.permissions = [
      ...new Set(selected.flatMap((role) => role.permissionCodes)),
    ];
    user.authzVersion += 1;
    this.audits.push({
      action: "system.user.roles-assigned",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
  }

  async listRoles(): Promise<RoleSummary[]> {
    return structuredClone(this.roles);
  }

  async listPermissions(): Promise<PermissionSummary[]> {
    return structuredClone(this.permissions);
  }

  async createPermission(
    actor: AuthUser,
    input: CreatePermissionRequest,
    evidence: RequestEvidence,
  ): Promise<PermissionSummary> {
    if (this.permissions.some(({ code }) => code === input.code))
      throw new Error("PERMISSION_ALREADY_EXISTS");
    const permission: PermissionSummary = {
      id: randomUUID(),
      ...input,
      protected: false,
    };
    this.permissions.push(permission);
    this.audits.push({
      action: "system.permission.created",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
    return structuredClone(permission);
  }

  async createRole(
    actor: AuthUser,
    input: CreateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary> {
    if (this.roles.some((role) => role.code === input.code))
      throw new Error("ROLE_ALREADY_EXISTS");
    if (
      input.permissionCodes.some(
        (permission) =>
          !this.permissions.some(({ code }) => code === permission),
      )
    )
      throw new Error("ROLE_PERMISSION_UNKNOWN");
    const role: RoleSummary = {
      id: randomUUID(),
      code: input.code,
      name: input.name,
      description: input.description ?? null,
      status: "active",
      protected: false,
      permissionCodes: [...input.permissionCodes],
    };
    this.roles.push(role);
    this.audits.push({
      action: "system.role.created",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
    return structuredClone(role);
  }

  async updateRole(
    actor: AuthUser,
    roleId: string,
    update: UpdateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary> {
    const role = this.roles.find((candidate) => candidate.id === roleId);
    if (!role) throw new Error("ROLE_NOT_FOUND");
    if (
      role.protected &&
      (update.status !== undefined || update.permissionCodes !== undefined)
    )
      throw new Error("ROLE_PROTECTED");
    Object.assign(role, update);
    for (const user of this.users)
      if (user.roles.includes(role.code)) user.authzVersion += 1;
    this.audits.push({
      action: "system.role.updated",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
    return structuredClone(role);
  }

  async listMenus(): Promise<MenuSummary[]> {
    return structuredClone(this.menus);
  }

  async createMenu(
    actor: AuthUser,
    input: CreateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary> {
    if (
      input.parentId &&
      !this.menus.some(
        (menu) => menu.id === input.parentId && menu.type === "group",
      )
    )
      throw new Error("MENU_PARENT_INVALID");
    const menu: MenuSummary = { id: randomUUID(), ...input };
    this.menus.push(menu);
    this.audits.push({
      action: "system.menu.created",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
    return structuredClone(menu);
  }

  async updateMenu(
    actor: AuthUser,
    menuId: string,
    update: UpdateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary> {
    const menu = this.menus.find((candidate) => candidate.id === menuId);
    if (!menu) throw new Error("MENU_NOT_FOUND");
    const nextType = update.type ?? menu.type;
    const nextPath = "path" in update ? update.path : menu.path;
    if (
      (nextType === "group" && nextPath !== null) ||
      (nextType !== "group" && !nextPath)
    )
      throw new Error("MENU_PATH_INVALID");
    if (
      menu.type === "group" &&
      nextType !== "group" &&
      this.menus.some((candidate) => candidate.parentId === menuId)
    )
      throw new Error("MENU_CHILDREN_PRESENT");
    if (update.parentId) {
      const parent = this.menus.find(
        (candidate) => candidate.id === update.parentId,
      );
      if (!parent || parent.type !== "group")
        throw new Error("MENU_PARENT_INVALID");
      let cursor: MenuSummary | undefined = parent;
      while (cursor) {
        if (cursor.id === menuId) throw new Error("MENU_CYCLE_INVALID");
        cursor = cursor.parentId
          ? this.menus.find((candidate) => candidate.id === cursor?.parentId)
          : undefined;
      }
    }
    Object.assign(menu, update);
    this.audits.push({
      action: "system.menu.updated",
      actorId: actor.id,
      correlationId: evidence.correlationId,
    });
    return structuredClone(menu);
  }

  async listAuditEvents(): Promise<AuditEventSummary[]> {
    return this.audits
      .slice()
      .reverse()
      .map((audit, index) => ({
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        occurredAt: new Date().toISOString(),
        actorLabel: audit.actorId,
        source: "web",
        action: audit.action,
        targetType: "platform",
        targetId: audit.actorId,
        result: "succeeded",
        correlationId: audit.correlationId,
        metadata: {},
      }));
  }

  async listLoginEvents(): Promise<LoginEventSummary[]> {
    return structuredClone(this.loginEvents);
  }

  async cleanupSessions(cutoff: Date): Promise<number> {
    let deleted = 0;
    for (const [id, session] of this.sessions) {
      const terminalAt = session.revokedAt ?? session.absoluteExpiresAt;
      if (terminalAt < cutoff) {
        this.sessions.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }

  async readiness() {
    return {
      ready: this.users.some(
        (candidate) =>
          candidate.status === "active" &&
          candidate.roles.includes("super_admin"),
      ),
      migrationCount: 4,
      permissionCount: this.permissions.length,
      roleCount: this.roles.length,
      menuCount: this.menus.length,
      activeSuperAdminCount: this.users.filter(
        (candidate) =>
          candidate.status === "active" &&
          candidate.roles.includes("super_admin"),
      ).length,
    };
  }

  async operationalMetrics(now = new Date()) {
    const sessions = [...this.sessions.values()];
    return {
      activeSessions: sessions.filter(
        (session) =>
          !session.revokedAt &&
          session.idleExpiresAt > now &&
          session.absoluteExpiresAt > now,
      ).length,
      revokedSessions: sessions.filter((session) => session.revokedAt).length,
      expiredSessions: sessions.filter(
        (session) =>
          !session.revokedAt &&
          (session.idleExpiresAt <= now || session.absoluteExpiresAt <= now),
      ).length,
      blockedLoginBuckets: [...this.rateLimits.values()].filter(
        (limit) => limit.blockedUntil && limit.blockedUntil > now,
      ).length,
      pendingOutbox: 0,
      failedOutbox: 0,
      oldestPendingOutboxSeconds: 0,
      activeControlSessions: 0,
      orphanedControlSessions: 0,
      pendingPlatformOperations: 0,
      failedPlatformOperations: 0,
    };
  }

  async beginControllerMutation(
    input: ControllerMutationStart,
  ): Promise<ControllerMutationStartResult> {
    const key = `${input.actorId}:${input.mutationType}:${input.idempotencyKey}`;
    const existing = this.controllerMutations.get(key);
    if (existing) {
      if (existing.requestHash !== input.requestHash)
        return { state: "conflict" };
      if (existing.status !== "pending")
        return existing.status === "succeeded"
          ? {
              state: "replay",
              result: "succeeded",
              response: structuredClone(existing.response),
            }
          : {
              state: "replay",
              result: "failed",
              ...(existing.errorCode ? { errorCode: existing.errorCode } : {}),
            };
      return { state: "pending" };
    }
    this.controllerMutations.set(key, {
      requestHash: input.requestHash,
      status: "pending",
    });
    this.audits.push({
      action: `controller.${input.mutationType}.requested`,
      actorId: input.actorId,
      correlationId: input.correlationId,
    });
    return { state: "new" };
  }

  async finishControllerMutation(
    input: ControllerMutationFinish,
  ): Promise<void> {
    const key = `${input.actorId}:${input.mutationType}:${input.idempotencyKey}`;
    this.controllerMutations.set(key, {
      requestHash: input.requestHash,
      status: input.result,
      response: structuredClone(input.response),
      errorCode: input.errorCode,
    });
    this.audits.push({
      action: `controller.${input.mutationType}`,
      actorId: input.actorId,
      correlationId: input.correlationId,
    });
  }
}
