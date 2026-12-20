import type {
  CreateMenuRequest,
  CreatePermissionRequest,
  CreateRoleRequest,
  CreateUserRequest,
  MenuSummary,
  PermissionSummary,
  AuditEventSummary,
  LoginEventSummary,
  NavigationItem,
  RoleSummary,
  UpdateMenuRequest,
  UpdateRoleRequest,
  UserSummary,
} from "@redroid/shared";

import type { PlatformOperations } from "../operations.js";
import type { AuthUser, RequestEvidence, StoredSession } from "./model.js";

export interface CreateMobileApiTokenRecord {
  userId: string;
  name: string;
  prefix: string;
  tokenHash: string;
  scopes: readonly string[];
  expiresAt: Date;
}

export interface MobileAuditRecord {
  action:
    | "auth.mobile.login"
    | "auth.mobile.logout"
    | "auth.mobile.pairing.create"
    | "auth.mobile.pair"
    | "auth.mobile.device.revoke"
    | "mobile.diagnostics.upload";
  userId: string;
  actorLabel: string;
  sessionId: string;
  evidence: RequestEvidence;
  metadata: Record<string, string | number | boolean | null>;
}

export interface MobileDeviceRecord {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
}

export interface CreateSessionRecord {
  accountHash: string;
  tokenHash: string;
  csrfSecretHash: string;
  user: AuthUser;
  scopes: string[] | null;
  previousTokenHash: string | null;
  now: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  evidence: RequestEvidence;
}

export interface AuthRepository extends PlatformOperations {
  findUserByAccount(account: string): Promise<AuthUser | null>;
  findUserById(id: string): Promise<AuthUser | null>;
  /**
   * Resolves an API token to its owner, or null when the token is unknown,
   * revoked or expired. Also stamps `last_used_at`, which is the only signal
   * an operator has that a token is still in circulation.
   */
  findUserByApiTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<{ user: AuthUser; tokenId: string; scopes: string[] } | null>;
  createMobileApiToken(
    input: CreateMobileApiTokenRecord,
  ): Promise<{ id: string }>;
  revokeMobileApiToken(tokenId: string): Promise<void>;
  findMobileApiToken(
    tokenId: string,
  ): Promise<{ id: string; userId: string; name: string } | null>;
  recordMobileAudit(input: MobileAuditRecord): Promise<void>;
  findMobileLoginApiTokenId(sessionId: string): Promise<string | null>;
  listMobileDevices(userId: string): Promise<MobileDeviceRecord[]>;
  listMobileSessionIds(tokenId: string): Promise<string[]>;
  revokeSessionById(
    sessionId: string,
    reason: string,
    actorLabel: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  findSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: StoredSession; user: AuthUser } | null>;
  createSession(record: CreateSessionRecord): Promise<StoredSession>;
  recordFailedLogin(
    accountHash: string,
    errorCode: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  consumeLoginRateLimit(
    keyHashes: readonly string[],
    now: Date,
    windowMs: number,
    maxAttempts: number,
    blockMs: number,
  ): Promise<Date | null>;
  settleSuccessfulLoginRateLimits(
    accountKeyHash: string,
    ipKeyHash: string,
    maxAttempts: number,
  ): Promise<void>;
  touchSession(
    id: string,
    lastSeenAt: Date,
    idleExpiresAt: Date,
  ): Promise<void>;
  updateCsrfSecret(id: string, csrfSecretHash: string): Promise<void>;
  revokeSession(
    session: StoredSession,
    reason: string,
    actorLabel: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  listNavigation(): Promise<NavigationItem[]>;
  changePassword(
    user: AuthUser,
    passwordHash: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  listUsers(): Promise<UserSummary[]>;
  createUser(
    actor: AuthUser,
    input: Omit<CreateUserRequest, "password"> & { passwordHash: string },
    evidence: RequestEvidence,
  ): Promise<UserSummary>;
  resetUserPassword(
    actor: AuthUser,
    userId: string,
    passwordHash: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  disableUser(
    actor: AuthUser,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  enableUser(
    actor: AuthUser,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  deleteUser(
    actor: AuthUser,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void>;
  assignUserRoles(
    actor: AuthUser,
    userId: string,
    roleIds: string[],
    evidence: RequestEvidence,
  ): Promise<void>;
  listRoles(): Promise<RoleSummary[]>;
  listPermissions(): Promise<PermissionSummary[]>;
  createPermission(
    actor: AuthUser,
    input: CreatePermissionRequest,
    evidence: RequestEvidence,
  ): Promise<PermissionSummary>;
  createRole(
    actor: AuthUser,
    input: CreateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary>;
  updateRole(
    actor: AuthUser,
    roleId: string,
    update: UpdateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary>;
  listMenus(): Promise<MenuSummary[]>;
  createMenu(
    actor: AuthUser,
    input: CreateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary>;
  updateMenu(
    actor: AuthUser,
    menuId: string,
    update: UpdateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary>;
  listAuditEvents(): Promise<AuditEventSummary[]>;
  listLoginEvents(): Promise<LoginEventSummary[]>;
  cleanupSessions(cutoff: Date): Promise<number>;
}
