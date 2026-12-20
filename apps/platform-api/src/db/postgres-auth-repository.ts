import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import {
  ALL_PERMISSION_CODES,
  navigationItemSchema,
  permissionCodeSchema,
  type CreateMenuRequest,
  type CreatePermissionRequest,
  type CreateRoleRequest,
  type CreateUserRequest,
  type MenuSummary,
  type AuditEventSummary,
  type LoginEventSummary,
  type NavigationItem,
  type PermissionCode,
  type PermissionSummary,
  type RoleSummary,
  type UpdateMenuRequest,
  type UpdateRoleRequest,
  type UserSummary,
} from "@redroid/shared";

import type {
  AuthUser,
  RequestEvidence,
  StoredSession,
  UserStatus,
} from "../auth/model.js";
import type {
  AuthRepository,
  CreateMobileApiTokenRecord,
  CreateSessionRecord,
  MobileAuditRecord,
} from "../auth/repository.js";
import type {
  ControllerMutationFinish,
  ControllerMutationStart,
  ControllerMutationStartResult,
} from "../operations.js";
import type { AuditOutboxEvent } from "../audit-outbox.js";
import * as schema from "./schema.js";

type Database = PostgresJsDatabase<typeof schema>;

const storedSession = (
  row: typeof schema.webSessions.$inferSelect,
): StoredSession => ({
  id: row.id,
  tokenHash: row.tokenHash,
  csrfSecretHash: row.csrfSecretHash,
  scopes: row.scopes ?? null,
  userId: row.userId,
  authzVersion: row.authzVersion,
  recentAuthenticationAt: row.recentAuthenticationAt,
  createdAt: row.createdAt,
  lastSeenAt: row.lastSeenAt,
  idleExpiresAt: row.idleExpiresAt,
  absoluteExpiresAt: row.absoluteExpiresAt,
  revokedAt: row.revokedAt,
  revokeReason: row.revokeReason,
});

const readApiTokenId = (metadata: unknown): string | null => {
  if (!metadata || typeof metadata !== "object" || !("apiTokenId" in metadata))
    return null;
  const apiTokenId = metadata.apiTokenId;
  return typeof apiTokenId === "string" ? apiTokenId : null;
};

export class PostgresAuthRepository implements AuthRepository {
  private constructor(
    private readonly db: Database,
    readonly client: Sql,
  ) {}

  static connect(url: string): PostgresAuthRepository {
    const client = postgres(url, { max: 10, prepare: false });
    return new PostgresAuthRepository(drizzle(client, { schema }), client);
  }

  private async hydrateUser(
    row: typeof schema.users.$inferSelect,
  ): Promise<AuthUser> {
    const roleRows = await this.db
      .select({ code: schema.roles.code })
      .from(schema.userRoles)
      .innerJoin(schema.roles, eq(schema.userRoles.roleId, schema.roles.id))
      .where(
        and(
          eq(schema.userRoles.userId, row.id),
          eq(schema.roles.status, "active"),
        ),
      );
    const permissionRows = await this.db
      .select({ code: schema.permissions.code })
      .from(schema.userRoles)
      .innerJoin(schema.roles, eq(schema.userRoles.roleId, schema.roles.id))
      .innerJoin(
        schema.rolePermissions,
        eq(schema.roles.id, schema.rolePermissions.roleId),
      )
      .innerJoin(
        schema.permissions,
        eq(schema.rolePermissions.permissionId, schema.permissions.id),
      )
      .where(
        and(
          eq(schema.userRoles.userId, row.id),
          eq(schema.roles.status, "active"),
        ),
      );
    const permissions = [
      ...new Set(
        permissionRows.map(({ code }) => permissionCodeSchema.parse(code)),
      ),
    ] as PermissionCode[];
    return {
      id: row.id,
      username: row.username,
      email: row.email,
      nickname: row.nickname,
      passwordHash: row.passwordHash,
      status: row.status as UserStatus,
      authzVersion: row.authzVersion,
      passwordChangeRequired: row.passwordChangeRequired,
      roles: roleRows.map(({ code }) => code),
      permissions,
    };
  }

  async findUserById(id: string): Promise<AuthUser | null> {
    const [row] = await this.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, id))
      .limit(1);
    return row ? this.hydrateUser(row) : null;
  }

  async findUserByAccount(account: string): Promise<AuthUser | null> {
    const [row] = await this.db
      .select()
      .from(schema.users)
      .where(
        or(
          eq(
            sql<string>`lower(${schema.users.username})`,
            account.toLowerCase(),
          ),
          eq(sql<string>`lower(${schema.users.email})`, account.toLowerCase()),
        ),
      )
      .limit(1);
    return row ? this.hydrateUser(row) : null;
  }

  async findSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: StoredSession; user: AuthUser } | null> {
    const [row] = await this.db
      .select({ session: schema.webSessions, user: schema.users })
      .from(schema.webSessions)
      .innerJoin(schema.users, eq(schema.webSessions.userId, schema.users.id))
      .where(eq(schema.webSessions.tokenHash, tokenHash))
      .limit(1);
    return row
      ? {
          session: storedSession(row.session),
          user: await this.hydrateUser(row.user),
        }
      : null;
  }

  async findUserByApiTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<{ user: AuthUser; tokenId: string; scopes: string[] } | null> {
    const [row] = await this.db
      .select({ token: schema.apiTokens, user: schema.users })
      .from(schema.apiTokens)
      .innerJoin(schema.users, eq(schema.apiTokens.userId, schema.users.id))
      .where(eq(schema.apiTokens.tokenHash, tokenHash))
      .limit(1);
    if (!row) return null;
    if (row.token.revokedAt) return null;
    if (row.token.expiresAt && row.token.expiresAt <= now) return null;
    await this.db
      .update(schema.apiTokens)
      .set({ lastUsedAt: now })
      .where(eq(schema.apiTokens.id, row.token.id));
    return {
      user: await this.hydrateUser(row.user),
      tokenId: row.token.id,
      scopes: Array.isArray(row.token.scopes)
        ? row.token.scopes.map(String)
        : [],
    };
  }

  async createMobileApiToken(
    input: CreateMobileApiTokenRecord,
  ): Promise<{ id: string }> {
    const [created] = await this.db
      .insert(schema.apiTokens)
      .values({
        userId: input.userId,
        name: input.name,
        tokenPrefix: input.prefix,
        tokenHash: input.tokenHash,
        scopes: [...input.scopes],
        expiresAt: input.expiresAt,
      })
      .returning({ id: schema.apiTokens.id });
    if (!created) throw new Error("mobile API token insert returned no row");
    return created;
  }

  async revokeMobileApiToken(tokenId: string): Promise<void> {
    await this.db
      .update(schema.apiTokens)
      .set({ revokedAt: new Date() })
      .where(eq(schema.apiTokens.id, tokenId));
  }

  async findMobileApiToken(
    tokenId: string,
  ): Promise<{ id: string; userId: string; name: string } | null> {
    const [row] = await this.db
      .select({
        id: schema.apiTokens.id,
        userId: schema.apiTokens.userId,
        name: schema.apiTokens.name,
      })
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.id, tokenId))
      .limit(1);
    return row ?? null;
  }

  async recordMobileAudit(input: MobileAuditRecord): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: input.userId,
          actorLabel: input.actorLabel,
          source: "api",
          action: input.action,
          targetType: "web_session",
          targetId: input.sessionId,
          result: "succeeded",
          requestId: input.evidence.requestId,
          correlationId: input.evidence.correlationId,
          metadataJson: input.metadata,
          ipHash: input.evidence.ipHash,
          userAgentSummary: input.evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("mobile audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: input.evidence.correlationId,
        },
      });
    });
  }

  async findMobileLoginApiTokenId(sessionId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ metadata: schema.platformAuditEvents.metadataJson })
      .from(schema.platformAuditEvents)
      .where(
        and(
          inArray(schema.platformAuditEvents.action, [
            "auth.mobile.login",
            "auth.mobile.pair",
          ]),
          eq(schema.platformAuditEvents.targetId, sessionId),
        ),
      )
      .orderBy(desc(schema.platformAuditEvents.occurredAt))
      .limit(1);
    return readApiTokenId(row?.metadata);
  }

  async listMobileDevices(userId: string) {
    return this.db
      .select({
        id: schema.apiTokens.id,
        name: schema.apiTokens.name,
        createdAt: schema.apiTokens.createdAt,
        lastUsedAt: schema.apiTokens.lastUsedAt,
        expiresAt: schema.apiTokens.expiresAt,
      })
      .from(schema.apiTokens)
      .where(
        and(
          eq(schema.apiTokens.userId, userId),
          isNull(schema.apiTokens.revokedAt),
          sql`${schema.apiTokens.name} LIKE 'mobile:%'`,
        ),
      );
  }

  async listMobileSessionIds(tokenId: string): Promise<string[]> {
    const rows = await this.client<{ target_id: string }[]>`
      SELECT target_id FROM platform_audit_events
      WHERE action IN ('auth.mobile.login', 'auth.mobile.pair')
        AND metadata_json->>'apiTokenId' = ${tokenId}
        AND target_id IS NOT NULL
    `;
    return rows.map((row) => row.target_id);
  }

  async revokeSessionById(
    sessionId: string,
    reason: string,
    _actorLabel: string,
    _evidence: RequestEvidence,
  ): Promise<void> {
    await this.db
      .update(schema.webSessions)
      .set({ revokedAt: new Date(), revokeReason: reason })
      .where(
        and(
          eq(schema.webSessions.id, sessionId),
          isNull(schema.webSessions.revokedAt),
        ),
      );
  }

  async createSession(record: CreateSessionRecord): Promise<StoredSession> {
    return this.db.transaction(async (tx) => {
      if (record.previousTokenHash) {
        await tx
          .update(schema.webSessions)
          .set({ revokedAt: record.now, revokeReason: "login_rotation" })
          .where(
            and(
              eq(schema.webSessions.tokenHash, record.previousTokenHash),
              isNull(schema.webSessions.revokedAt),
            ),
          );
      }
      const [created] = await tx
        .insert(schema.webSessions)
        .values({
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
        })
        .returning();
      if (!created) throw new Error("session insert returned no row");
      await tx
        .update(schema.users)
        .set({ lastLoginAt: record.now, updatedAt: record.now })
        .where(eq(schema.users.id, record.user.id));
      await tx.insert(schema.loginEvents).values({
        userId: record.user.id,
        accountHash: record.accountHash,
        result: "succeeded",
        requestId: record.evidence.requestId,
        correlationId: record.evidence.correlationId,
        ipHash: record.evidence.ipHash,
        userAgentSummary: record.evidence.userAgentSummary,
      });
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: record.user.id,
          actorLabel: record.user.username,
          source: "web",
          action: "auth.login",
          targetType: "web_session",
          targetId: created.id,
          result: "succeeded",
          requestId: record.evidence.requestId,
          correlationId: record.evidence.correlationId,
          metadataJson: {},
          ipHash: record.evidence.ipHash,
          userAgentSummary: record.evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: record.evidence.correlationId,
        },
      });
      return storedSession(created);
    });
  }

  async recordFailedLogin(
    accountHash: string,
    errorCode: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.insert(schema.loginEvents).values({
      accountHash,
      result: "failed",
      errorCode,
      requestId: evidence.requestId,
      correlationId: evidence.correlationId,
      ipHash: evidence.ipHash,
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
    return this.client.begin(async (tx) => {
      let latestBlock: Date | null = null;
      for (const keyHash of [...new Set(keyHashes)].sort()) {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${keyHash}))`;
        const [existing] = await tx<
          Array<{
            window_started_at: Date | string;
            attempts: number;
            blocked_until: Date | string | null;
          }>
        >`SELECT window_started_at, attempts, blocked_until FROM login_rate_limits WHERE key_hash = ${keyHash}`;
        const existingBlockedUntil = existing?.blocked_until
          ? new Date(existing.blocked_until)
          : null;
        if (existingBlockedUntil && existingBlockedUntil > now) {
          if (!latestBlock || existingBlockedUntil > latestBlock)
            latestBlock = existingBlockedUntil;
          continue;
        }
        const existingWindowStartedAt = existing
          ? new Date(existing.window_started_at)
          : null;
        const withinWindow =
          existingWindowStartedAt &&
          now.getTime() - existingWindowStartedAt.getTime() < windowMs;
        const attempts = withinWindow && existing ? existing.attempts + 1 : 1;
        const blockedUntil =
          attempts > maxAttempts ? new Date(now.getTime() + blockMs) : null;
        const windowStartedAt = withinWindow
          ? existingWindowStartedAt.toISOString()
          : now.toISOString();
        await tx`
          INSERT INTO login_rate_limits (key_hash, window_started_at, attempts, blocked_until, updated_at)
          VALUES (${keyHash}, ${windowStartedAt}, ${attempts}, ${blockedUntil?.toISOString() ?? null}, ${now.toISOString()})
          ON CONFLICT (key_hash) DO UPDATE SET
            window_started_at = EXCLUDED.window_started_at,
            attempts = EXCLUDED.attempts,
            blocked_until = EXCLUDED.blocked_until,
            updated_at = EXCLUDED.updated_at
        `;
        if (blockedUntil && (!latestBlock || blockedUntil > latestBlock))
          latestBlock = blockedUntil;
      }
      return latestBlock;
    });
  }

  async settleSuccessfulLoginRateLimits(
    accountKeyHash: string,
    ipKeyHash: string,
    maxAttempts: number,
  ): Promise<void> {
    await this.client.begin(async (tx) => {
      for (const keyHash of [accountKeyHash, ipKeyHash].sort())
        await tx`SELECT pg_advisory_xact_lock(hashtext(${keyHash}))`;
      await tx`DELETE FROM login_rate_limits WHERE key_hash = ${accountKeyHash}`;
      const [ipLimit] = await tx<
        Array<{ attempts: number; blocked_until: Date | string | null }>
      >`SELECT attempts, blocked_until FROM login_rate_limits WHERE key_hash = ${ipKeyHash}`;
      if (!ipLimit) return;
      const attempts = ipLimit.attempts - 1;
      if (attempts < 1) {
        await tx`DELETE FROM login_rate_limits WHERE key_hash = ${ipKeyHash}`;
        return;
      }
      await tx`
        UPDATE login_rate_limits
        SET attempts = ${attempts},
            blocked_until = ${attempts > maxAttempts ? ipLimit.blocked_until : null},
            updated_at = now()
        WHERE key_hash = ${ipKeyHash}
      `;
    });
  }

  async touchSession(
    id: string,
    lastSeenAt: Date,
    idleExpiresAt: Date,
  ): Promise<void> {
    await this.db
      .update(schema.webSessions)
      .set({ lastSeenAt, idleExpiresAt })
      .where(eq(schema.webSessions.id, id));
  }

  async updateCsrfSecret(id: string, csrfSecretHash: string): Promise<void> {
    await this.db
      .update(schema.webSessions)
      .set({ csrfSecretHash })
      .where(eq(schema.webSessions.id, id));
  }

  async revokeSession(
    session: StoredSession,
    reason: string,
    actorLabel: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const revokedAt = new Date();
      const changed = await tx
        .update(schema.webSessions)
        .set({ revokedAt, revokeReason: reason })
        .where(
          and(
            eq(schema.webSessions.id, session.id),
            isNull(schema.webSessions.revokedAt),
          ),
        )
        .returning({ id: schema.webSessions.id });
      if (changed.length === 0) return;
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: session.userId,
          actorLabel,
          source: "web",
          action: "auth.logout",
          targetType: "web_session",
          targetId: session.id,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { reason },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (audit) {
        await tx.insert(schema.auditOutbox).values({
          eventType: "platform.audit.created",
          aggregateType: "platform_audit_event",
          aggregateId: audit.id,
          payloadJson: {
            auditEventId: audit.id,
            correlationId: evidence.correlationId,
          },
        });
      }
    });
  }

  async changePassword(
    user: AuthUser,
    passwordHash: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(schema.users)
        .set({
          passwordHash,
          passwordChangeRequired: false,
          passwordChangedAt: now,
          authzVersion: sql`${schema.users.authzVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, user.id));
      await tx
        .update(schema.webSessions)
        .set({ revokedAt: now, revokeReason: "password_changed" })
        .where(
          and(
            eq(schema.webSessions.userId, user.id),
            isNull(schema.webSessions.revokedAt),
          ),
        );
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: user.id,
          actorLabel: user.username,
          source: "web",
          action: "auth.password.changed",
          targetType: "user",
          targetId: user.id,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { revokedAllSessions: true },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
  }

  async listUsers(): Promise<UserSummary[]> {
    const rows = await this.db
      .select()
      .from(schema.users)
      .orderBy(asc(schema.users.username));
    return Promise.all(
      rows.map(async (row) => {
        const user = await this.hydrateUser(row);
        return {
          id: user.id,
          username: user.username,
          email: user.email,
          nickname: user.nickname,
          status: user.status,
          authzVersion: user.authzVersion,
          passwordChangeRequired: user.passwordChangeRequired,
          roles: user.roles,
        };
      }),
    );
  }

  async createUser(
    actor: AuthUser,
    input: Omit<CreateUserRequest, "password"> & { passwordHash: string },
    evidence: RequestEvidence,
  ): Promise<UserSummary> {
    let userId = "";
    await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('redroid-cloud:user-create'))`,
      );
      const [existing] = await tx
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(
          or(
            sql`lower(${schema.users.username}) = lower(${input.username})`,
            sql`lower(${schema.users.email}) = lower(${input.email})`,
          ),
        )
        .limit(1);
      if (existing) throw new Error("USER_ALREADY_EXISTS");
      const roleRows = input.roleIds.length
        ? await tx
            .select({ id: schema.roles.id })
            .from(schema.roles)
            .where(
              and(
                inArray(schema.roles.id, input.roleIds),
                eq(schema.roles.status, "active"),
              ),
            )
        : [];
      if (roleRows.length !== new Set(input.roleIds).size)
        throw new Error("ROLE_NOT_FOUND");
      const [created] = await tx
        .insert(schema.users)
        .values({
          username: input.username,
          email: input.email,
          nickname: input.nickname ?? null,
          passwordHash: input.passwordHash,
          status: "active",
          passwordChangeRequired: false,
        })
        .returning({ id: schema.users.id });
      if (!created) throw new Error("user insert returned no row");
      userId = created.id;
      if (roleRows.length)
        await tx
          .insert(schema.userRoles)
          .values(
            roleRows.map((role) => ({ userId: created.id, roleId: role.id })),
          );
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.user.created",
          targetType: "user",
          targetId: created.id,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { roleCount: roleRows.length },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
    const result = (await this.listUsers()).find((user) => user.id === userId);
    if (!result) throw new Error("USER_NOT_FOUND");
    return result;
  }

  async resetUserPassword(
    actor: AuthUser,
    userId: string,
    passwordHash: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const now = new Date();
      const changed = await tx
        .update(schema.users)
        .set({
          passwordHash,
          passwordChangeRequired: true,
          passwordChangedAt: now,
          authzVersion: sql`${schema.users.authzVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, userId))
        .returning({ id: schema.users.id });
      if (changed.length === 0) throw new Error("USER_NOT_FOUND");
      await tx
        .update(schema.webSessions)
        .set({ revokedAt: now, revokeReason: "password_reset" })
        .where(
          and(
            eq(schema.webSessions.userId, userId),
            isNull(schema.webSessions.revokedAt),
          ),
        );
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.user.password-reset",
          targetType: "user",
          targetId: userId,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { reason, revokedAllSessions: true },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
  }

  async disableUser(
    actor: AuthUser,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const now = new Date();
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('redroid-cloud:last-super-admin'))`,
      );
      const targetRows = await tx.execute<{
        status: string;
        is_super_admin: boolean;
      }>(sql`
        SELECT
          u.status,
          EXISTS (
            SELECT 1
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            WHERE ur.user_id = u.id
              AND r.code = 'super_admin'
              AND r.status = 'active'
          ) AS is_super_admin
        FROM users u
        WHERE u.id = ${userId}
        FOR UPDATE
      `);
      const target = targetRows[0];
      if (!target) throw new Error("USER_NOT_FOUND");
      if (target.status === "active" && target.is_super_admin) {
        const remainingRows = await tx.execute<{ count: number }>(sql`
          SELECT count(DISTINCT u.id)::int AS count
          FROM users u
          JOIN user_roles ur ON ur.user_id = u.id
          JOIN roles r ON r.id = ur.role_id
          WHERE u.status = 'active'
            AND u.id <> ${userId}
            AND r.code = 'super_admin'
            AND r.status = 'active'
        `);
        if ((remainingRows[0]?.count ?? 0) < 1)
          throw new Error("LAST_SUPER_ADMIN_REQUIRED");
      }
      const changed = await tx
        .update(schema.users)
        .set({
          status: "disabled",
          authzVersion: sql`${schema.users.authzVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, userId))
        .returning({ id: schema.users.id });
      if (changed.length === 0) throw new Error("USER_NOT_FOUND");
      await tx
        .update(schema.webSessions)
        .set({ revokedAt: now, revokeReason: "user_disabled" })
        .where(
          and(
            eq(schema.webSessions.userId, userId),
            isNull(schema.webSessions.revokedAt),
          ),
        );
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.user.disabled",
          targetType: "user",
          targetId: userId,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { reason, revokedAllSessions: true },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
  }

  async enableUser(
    actor: AuthUser,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [target] = await tx
        .select({ status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      if (!target) throw new Error("USER_NOT_FOUND");
      if (target.status === "deleted") throw new Error("USER_DELETED");
      const now = new Date();
      await tx
        .update(schema.users)
        .set({
          status: "active",
          authzVersion: sql`${schema.users.authzVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, userId));
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.user.enabled",
          targetType: "user",
          targetId: userId,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { reason },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
  }

  async deleteUser(
    actor: AuthUser,
    userId: string,
    reason: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const now = new Date();
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('redroid-cloud:last-super-admin'))`,
      );
      const targets = await tx.execute<{
        status: string;
        is_super_admin: boolean;
      }>(
        sql`SELECT u.status, EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = 'super_admin' AND r.status = 'active') AS is_super_admin FROM users u WHERE u.id = ${userId} FOR UPDATE`,
      );
      const target = targets[0];
      if (!target) throw new Error("USER_NOT_FOUND");
      if (target.status === "active" && target.is_super_admin) {
        const remaining = await tx.execute<{ count: number }>(
          sql`SELECT count(DISTINCT u.id)::int AS count FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.status = 'active' AND u.id <> ${userId} AND r.code = 'super_admin' AND r.status = 'active'`,
        );
        if ((remaining[0]?.count ?? 0) < 1)
          throw new Error("LAST_SUPER_ADMIN_REQUIRED");
      }
      await tx
        .update(schema.users)
        .set({
          status: "deleted",
          authzVersion: sql`${schema.users.authzVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, userId));
      await tx
        .delete(schema.userRoles)
        .where(eq(schema.userRoles.userId, userId));
      await tx
        .update(schema.webSessions)
        .set({ revokedAt: now, revokeReason: "user_deleted" })
        .where(
          and(
            eq(schema.webSessions.userId, userId),
            isNull(schema.webSessions.revokedAt),
          ),
        );
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.user.deleted",
          targetType: "user",
          targetId: userId,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { reason, revokedAllSessions: true },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
  }

  async assignUserRoles(
    actor: AuthUser,
    userId: string,
    roleIds: string[],
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const now = new Date();
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('redroid-cloud:last-super-admin'))`,
      );
      const [target] = await tx
        .select({ id: schema.users.id, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      if (!target) throw new Error("USER_NOT_FOUND");
      const roleRows = roleIds.length
        ? await tx
            .select({ id: schema.roles.id, code: schema.roles.code })
            .from(schema.roles)
            .where(
              and(
                inArray(schema.roles.id, roleIds),
                eq(schema.roles.status, "active"),
              ),
            )
        : [];
      if (roleRows.length !== new Set(roleIds).size)
        throw new Error("ROLE_NOT_FOUND");
      const currentSuperRows = await tx.execute<{ value: boolean }>(
        sql`SELECT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ${userId} AND r.code = 'super_admin' AND r.status = 'active') AS value`,
      );
      const removesSuperAdmin =
        Boolean(currentSuperRows[0]?.value) &&
        !roleRows.some((role) => role.code === "super_admin");
      if (target.status === "active" && removesSuperAdmin) {
        const remaining = await tx.execute<{ count: number }>(
          sql`SELECT count(DISTINCT u.id)::int AS count FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.status = 'active' AND u.id <> ${userId} AND r.code = 'super_admin' AND r.status = 'active'`,
        );
        if ((remaining[0]?.count ?? 0) < 1)
          throw new Error("LAST_SUPER_ADMIN_REQUIRED");
      }
      await tx
        .delete(schema.userRoles)
        .where(eq(schema.userRoles.userId, userId));
      if (roleRows.length)
        await tx
          .insert(schema.userRoles)
          .values(roleRows.map((role) => ({ userId, roleId: role.id })));
      await tx
        .update(schema.users)
        .set({
          authzVersion: sql`${schema.users.authzVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, userId));
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.user.roles-assigned",
          targetType: "user",
          targetId: userId,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { roleCount: roleRows.length },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
  }

  async listRoles(): Promise<RoleSummary[]> {
    const roleRows = await this.db
      .select()
      .from(schema.roles)
      .orderBy(asc(schema.roles.code));
    return Promise.all(
      roleRows.map(async (role) => {
        const permissionRows = await this.db
          .select({ code: schema.permissions.code })
          .from(schema.rolePermissions)
          .innerJoin(
            schema.permissions,
            eq(schema.rolePermissions.permissionId, schema.permissions.id),
          )
          .where(eq(schema.rolePermissions.roleId, role.id))
          .orderBy(asc(schema.permissions.code));
        return {
          id: role.id,
          code: role.code,
          name: role.name,
          description: role.description,
          status: role.status as "active" | "disabled",
          protected: role.protected,
          permissionCodes: permissionRows.map(({ code }) =>
            permissionCodeSchema.parse(code),
          ),
        };
      }),
    );
  }

  async listPermissions(): Promise<PermissionSummary[]> {
    const rows = await this.db
      .select({
        id: schema.permissions.id,
        code: schema.permissions.code,
        name: schema.permissions.name,
        description: schema.permissions.description,
      })
      .from(schema.permissions)
      .orderBy(asc(schema.permissions.code));
    const builtIn = new Set<string>(ALL_PERMISSION_CODES);
    return rows.map((row) => ({
      ...row,
      code: permissionCodeSchema.parse(row.code),
      protected: builtIn.has(row.code),
    }));
  }

  async createPermission(
    actor: AuthUser,
    input: CreatePermissionRequest,
    evidence: RequestEvidence,
  ): Promise<PermissionSummary> {
    let permissionId = "";
    await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('redroid-cloud:permission-create'))`,
      );
      const [existing] = await tx
        .select({ id: schema.permissions.id })
        .from(schema.permissions)
        .where(eq(schema.permissions.code, input.code))
        .limit(1);
      if (existing) throw new Error("PERMISSION_ALREADY_EXISTS");
      const [created] = await tx
        .insert(schema.permissions)
        .values({
          code: input.code,
          name: input.name,
          description: input.description,
        })
        .returning({ id: schema.permissions.id });
      if (!created) throw new Error("permission insert returned no row");
      permissionId = created.id;
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.permission.created",
          targetType: "permission",
          targetId: created.id,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { code: input.code },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
    const result = (await this.listPermissions()).find(
      ({ id }) => id === permissionId,
    );
    if (!result) throw new Error("PERMISSION_NOT_FOUND");
    return result;
  }

  async createRole(
    actor: AuthUser,
    input: CreateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary> {
    let roleId = "";
    await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('redroid-cloud:role-create'))`,
      );
      const [existing] = await tx
        .select({ id: schema.roles.id })
        .from(schema.roles)
        .where(eq(schema.roles.code, input.code))
        .limit(1);
      if (existing) throw new Error("ROLE_ALREADY_EXISTS");
      const permissionRows = input.permissionCodes.length
        ? await tx
            .select({ id: schema.permissions.id })
            .from(schema.permissions)
            .where(inArray(schema.permissions.code, input.permissionCodes))
        : [];
      if (permissionRows.length !== new Set(input.permissionCodes).size)
        throw new Error("ROLE_PERMISSION_UNKNOWN");
      const [created] = await tx
        .insert(schema.roles)
        .values({
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          status: "active",
          protected: false,
        })
        .returning({ id: schema.roles.id });
      if (!created) throw new Error("role insert returned no row");
      roleId = created.id;
      if (permissionRows.length)
        await tx.insert(schema.rolePermissions).values(
          permissionRows.map((permission) => ({
            roleId: created.id,
            permissionId: permission.id,
          })),
        );
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.role.created",
          targetType: "role",
          targetId: created.id,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { permissionCount: permissionRows.length },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
    const result = (await this.listRoles()).find((role) => role.id === roleId);
    if (!result) throw new Error("ROLE_NOT_FOUND");
    return result;
  }

  async updateRole(
    actor: AuthUser,
    roleId: string,
    update: UpdateRoleRequest,
    evidence: RequestEvidence,
  ): Promise<RoleSummary> {
    await this.db.transaction(async (tx) => {
      const [role] = await tx
        .select()
        .from(schema.roles)
        .where(eq(schema.roles.id, roleId))
        .limit(1);
      if (!role) throw new Error("ROLE_NOT_FOUND");
      if (
        role.protected &&
        (update.status !== undefined || update.permissionCodes !== undefined)
      )
        throw new Error("ROLE_PROTECTED");
      const now = new Date();
      await tx
        .update(schema.roles)
        .set({
          ...(update.name !== undefined ? { name: update.name } : {}),
          ...(update.description !== undefined
            ? { description: update.description }
            : {}),
          ...(update.status !== undefined ? { status: update.status } : {}),
          updatedAt: now,
        })
        .where(eq(schema.roles.id, roleId));
      if (update.permissionCodes) {
        const permissionRows = await tx
          .select({ id: schema.permissions.id, code: schema.permissions.code })
          .from(schema.permissions)
          .where(inArray(schema.permissions.code, update.permissionCodes));
        if (permissionRows.length !== new Set(update.permissionCodes).size)
          throw new Error("ROLE_PERMISSION_UNKNOWN");
        await tx
          .delete(schema.rolePermissions)
          .where(eq(schema.rolePermissions.roleId, roleId));
        if (permissionRows.length > 0)
          await tx.insert(schema.rolePermissions).values(
            permissionRows.map((permission) => ({
              roleId,
              permissionId: permission.id,
            })),
          );
      }
      const affected = await tx
        .select({ userId: schema.userRoles.userId })
        .from(schema.userRoles)
        .where(eq(schema.userRoles.roleId, roleId));
      if (affected.length > 0)
        await tx
          .update(schema.users)
          .set({
            authzVersion: sql`${schema.users.authzVersion} + 1`,
            updatedAt: now,
          })
          .where(
            inArray(
              schema.users.id,
              affected.map(({ userId }) => userId),
            ),
          );
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.role.updated",
          targetType: "role",
          targetId: roleId,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: {
            changedFields: Object.keys(update),
            affectedUsers: affected.length,
          },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
    const result = (await this.listRoles()).find((role) => role.id === roleId);
    if (!result) throw new Error("ROLE_NOT_FOUND");
    return result;
  }

  async listMenus(): Promise<MenuSummary[]> {
    const rows = await this.db
      .select()
      .from(schema.menus)
      .orderBy(asc(schema.menus.sort));
    return rows.map((row) => ({
      id: row.id,
      parentId: row.parentId,
      type: row.type as "group" | "page" | "external",
      nameKey: row.nameKey,
      path: row.path,
      permissionCode: row.permissionCode
        ? permissionCodeSchema.parse(row.permissionCode)
        : null,
      sort: row.sort,
      visible: row.visible,
    }));
  }

  async createMenu(
    actor: AuthUser,
    input: CreateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary> {
    let createdMenu: MenuSummary | null = null;
    await this.db.transaction(async (tx) => {
      if (input.parentId) {
        const [parent] = await tx
          .select({ type: schema.menus.type })
          .from(schema.menus)
          .where(eq(schema.menus.id, input.parentId))
          .limit(1);
        if (!parent || parent.type !== "group")
          throw new Error("MENU_PARENT_INVALID");
      }
      const [created] = await tx.insert(schema.menus).values(input).returning();
      if (!created) throw new Error("menu insert returned no row");
      createdMenu = {
        id: created.id,
        parentId: created.parentId,
        type: created.type as MenuSummary["type"],
        nameKey: created.nameKey,
        path: created.path,
        permissionCode: created.permissionCode
          ? permissionCodeSchema.parse(created.permissionCode)
          : null,
        sort: created.sort,
        visible: created.visible,
      };
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.menu.created",
          targetType: "menu",
          targetId: created.id,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { type: created.type },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
    if (!createdMenu) throw new Error("MENU_NOT_FOUND");
    return createdMenu;
  }

  async updateMenu(
    actor: AuthUser,
    menuId: string,
    update: UpdateMenuRequest,
    evidence: RequestEvidence,
  ): Promise<MenuSummary> {
    await this.db.transaction(async (tx) => {
      const menuRows = await tx
        .select({
          id: schema.menus.id,
          parentId: schema.menus.parentId,
          type: schema.menus.type,
          path: schema.menus.path,
        })
        .from(schema.menus);
      const current = menuRows.find(({ id }) => id === menuId);
      if (!current) throw new Error("MENU_NOT_FOUND");
      const nextType = update.type ?? current.type;
      const nextPath = "path" in update ? update.path : current.path;
      if (
        (nextType === "group" && nextPath !== null) ||
        (nextType !== "group" && !nextPath)
      )
        throw new Error("MENU_PATH_INVALID");
      if (
        current.type === "group" &&
        nextType !== "group" &&
        menuRows.some(({ parentId }) => parentId === menuId)
      )
        throw new Error("MENU_CHILDREN_PRESENT");
      if (update.parentId) {
        const byId = new Map(menuRows.map((row) => [row.id, row]));
        let parent = byId.get(update.parentId);
        if (!parent || parent.type !== "group")
          throw new Error("MENU_PARENT_INVALID");
        while (parent) {
          if (parent.id === menuId) throw new Error("MENU_CYCLE_INVALID");
          parent = parent.parentId ? byId.get(parent.parentId) : undefined;
        }
      }
      const [changed] = await tx
        .update(schema.menus)
        .set({ ...update, updatedAt: new Date() })
        .where(eq(schema.menus.id, menuId))
        .returning({ id: schema.menus.id });
      if (!changed) throw new Error("MENU_NOT_FOUND");
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: actor.id,
          actorLabel: actor.username,
          source: "web",
          action: "system.menu.updated",
          targetType: "menu",
          targetId: menuId,
          result: "succeeded",
          requestId: evidence.requestId,
          correlationId: evidence.correlationId,
          metadataJson: { changedFields: Object.keys(update) },
          ipHash: evidence.ipHash,
          userAgentSummary: evidence.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("audit insert returned no row");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: evidence.correlationId,
        },
      });
    });
    const result = (await this.listMenus()).find((menu) => menu.id === menuId);
    if (!result) throw new Error("MENU_NOT_FOUND");
    return result;
  }

  async listAuditEvents(): Promise<AuditEventSummary[]> {
    const rows = await this.db
      .select()
      .from(schema.platformAuditEvents)
      .orderBy(desc(schema.platformAuditEvents.occurredAt))
      .limit(100);
    return rows.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      actorLabel: row.actorLabel,
      source: row.source,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      result: row.result,
      correlationId: row.correlationId,
      metadata: row.metadataJson as Record<string, unknown>,
    }));
  }

  async listLoginEvents(): Promise<LoginEventSummary[]> {
    const rows = await this.db
      .select({
        id: schema.loginEvents.id,
        occurredAt: schema.loginEvents.occurredAt,
        username: schema.users.username,
        result: schema.loginEvents.result,
        errorCode: schema.loginEvents.errorCode,
        requestId: schema.loginEvents.requestId,
        correlationId: schema.loginEvents.correlationId,
        userAgentSummary: schema.loginEvents.userAgentSummary,
      })
      .from(schema.loginEvents)
      .leftJoin(schema.users, eq(schema.loginEvents.userId, schema.users.id))
      .orderBy(desc(schema.loginEvents.occurredAt))
      .limit(100);
    return rows.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      result: row.result,
      errorCode: row.errorCode,
      requestId: row.requestId,
      correlationId: row.correlationId,
      userAgentSummary: row.userAgentSummary,
      userLabel: row.username,
    }));
  }

  async cleanupSessions(cutoff: Date): Promise<number> {
    // control_session_records / control_tickets reference web_sessions with
    // ON DELETE RESTRICT, so a session still referenced by either cannot be
    // pruned without a 23503 FK violation. Skip those; they age out once the
    // referencing control records are gone.
    const deleted = await this.db
      .delete(schema.webSessions)
      .where(
        and(
          or(
            lt(schema.webSessions.revokedAt, cutoff),
            lt(schema.webSessions.idleExpiresAt, cutoff),
            lt(schema.webSessions.absoluteExpiresAt, cutoff),
          ),
          sql`NOT EXISTS (SELECT 1 FROM ${schema.controlSessionRecords} WHERE ${schema.controlSessionRecords.webSessionId} = ${schema.webSessions.id})`,
          sql`NOT EXISTS (SELECT 1 FROM ${schema.controlTickets} WHERE ${schema.controlTickets.webSessionId} = ${schema.webSessions.id})`,
        ),
      )
      .returning({ id: schema.webSessions.id });
    await this.db
      .delete(schema.loginRateLimits)
      .where(lt(schema.loginRateLimits.updatedAt, cutoff));
    return deleted.length;
  }

  async listNavigation(): Promise<NavigationItem[]> {
    const rows = await this.db
      .select()
      .from(schema.menus)
      .where(
        and(
          eq(schema.menus.visible, true),
          or(
            isNull(schema.menus.featureFlag),
            sql`EXISTS (
              SELECT 1 FROM ${schema.featureFlags} ff
              WHERE ff.key = ${schema.menus.featureFlag}
                AND ff.scope = 'global' AND ff.enabled = true
            )`,
          ),
        ),
      )
      .orderBy(schema.menus.sort);
    const children = new Map<string | null, typeof rows>();
    for (const row of rows)
      children.set(row.parentId, [...(children.get(row.parentId) ?? []), row]);
    const build = (parentId: string | null): NavigationItem[] =>
      (children.get(parentId) ?? []).map((row) =>
        navigationItemSchema.parse({
          id: row.id,
          type: row.type,
          nameKey: row.nameKey,
          path: row.path,
          icon: row.icon,
          permissionCode: row.permissionCode,
          activeMatch: row.activeMatch,
          children: build(row.id),
        }),
      );
    return build(null);
  }

  async readiness() {
    const requiredPermissionCodes = [...ALL_PERMISSION_CODES];
    const [snapshot] = await this.client<
      Array<{
        migration_count: number;
        latest_migration_count: number;
        permission_count: number;
        required_permission_count: number;
        role_count: number;
        menu_count: number;
        active_super_admin_count: number;
      }>
    >`
      SELECT
        (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS migration_count,
        (SELECT count(*)::int FROM drizzle.__drizzle_migrations
          WHERE hash = '29352ca90b5a98addbed8e1e134a6ec60cf117ad6510f393e7ae119b1eac053f'
            AND created_at = 1786492800000) AS latest_migration_count,
        (SELECT count(*)::int FROM permissions) AS permission_count,
        (SELECT count(*)::int FROM permissions
          WHERE code IN ${this.client(requiredPermissionCodes)}) AS required_permission_count,
        (SELECT count(*)::int FROM roles) AS role_count,
        (SELECT count(*)::int FROM menus) AS menu_count,
        (
          SELECT count(DISTINCT u.id)::int
          FROM users u
          JOIN user_roles ur ON ur.user_id = u.id
          JOIN roles r ON r.id = ur.role_id
          WHERE u.status = 'active'
            AND r.status = 'active'
            AND r.code = 'super_admin'
        ) AS active_super_admin_count
    `;
    if (!snapshot) throw new Error("readiness query returned no row");
    return {
      ready:
        snapshot.latest_migration_count === 1 &&
        snapshot.required_permission_count === ALL_PERMISSION_CODES.length &&
        snapshot.role_count >= 6 &&
        snapshot.menu_count >= 7 &&
        snapshot.active_super_admin_count >= 1,
      migrationCount: snapshot.migration_count,
      permissionCount: snapshot.permission_count,
      roleCount: snapshot.role_count,
      menuCount: snapshot.menu_count,
      activeSuperAdminCount: snapshot.active_super_admin_count,
    };
  }

  async operationalMetrics(now = new Date()) {
    const nowIso = now.toISOString();
    const [snapshot] = await this.client<
      Array<{
        active_sessions: number;
        revoked_sessions: number;
        expired_sessions: number;
        blocked_login_buckets: number;
        pending_outbox: number;
        failed_outbox: number;
        oldest_pending_outbox_seconds: number;
        active_control_sessions: number;
        orphaned_control_sessions: number;
        pending_platform_operations: number;
        failed_platform_operations: number;
      }>
    >`
      SELECT
        (SELECT count(*)::int FROM web_sessions
          WHERE revoked_at IS NULL AND idle_expires_at > ${nowIso}::timestamptz AND absolute_expires_at > ${nowIso}::timestamptz) AS active_sessions,
        (SELECT count(*)::int FROM web_sessions WHERE revoked_at IS NOT NULL) AS revoked_sessions,
        (SELECT count(*)::int FROM web_sessions
          WHERE revoked_at IS NULL AND (idle_expires_at <= ${nowIso}::timestamptz OR absolute_expires_at <= ${nowIso}::timestamptz)) AS expired_sessions,
        (SELECT count(*)::int FROM login_rate_limits WHERE blocked_until > ${nowIso}::timestamptz) AS blocked_login_buckets,
        (SELECT count(*)::int FROM audit_outbox WHERE status = 'pending') AS pending_outbox,
        (SELECT count(*)::int FROM audit_outbox WHERE status = 'failed') AS failed_outbox,
        COALESCE((SELECT greatest(0, extract(epoch FROM (${nowIso}::timestamptz - min(created_at))))::float8
          FROM audit_outbox WHERE status = 'pending'), 0) AS oldest_pending_outbox_seconds,
        (SELECT count(*)::int FROM control_session_records
          WHERE status IN ('requested','acquiring','active','reconnecting','releasing')) AS active_control_sessions,
        (SELECT count(*)::int FROM control_session_records WHERE status = 'orphaned') AS orphaned_control_sessions,
        (SELECT count(*)::int FROM platform_operations
          WHERE status IN ('requested','running','retrying')) AS pending_platform_operations,
        (SELECT count(*)::int FROM platform_operations WHERE status = 'failed') AS failed_platform_operations
    `;
    if (!snapshot) throw new Error("metrics query returned no row");
    return {
      activeSessions: snapshot.active_sessions,
      revokedSessions: snapshot.revoked_sessions,
      expiredSessions: snapshot.expired_sessions,
      blockedLoginBuckets: snapshot.blocked_login_buckets,
      pendingOutbox: snapshot.pending_outbox,
      failedOutbox: snapshot.failed_outbox,
      oldestPendingOutboxSeconds: snapshot.oldest_pending_outbox_seconds,
      activeControlSessions: snapshot.active_control_sessions,
      orphanedControlSessions: snapshot.orphaned_control_sessions,
      pendingPlatformOperations: snapshot.pending_platform_operations,
      failedPlatformOperations: snapshot.failed_platform_operations,
    };
  }

  async claimAuditOutbox(limit: number): Promise<AuditOutboxEvent[]> {
    const rows = await this.client<
      Array<{
        id: number;
        event_type: string;
        aggregate_type: string;
        aggregate_id: string;
        payload_json: Record<string, unknown>;
        attempt: number;
      }>
    >`
      WITH claimed AS (
        SELECT id
        FROM audit_outbox
        WHERE status = 'pending' AND next_attempt_at <= now()
        ORDER BY id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE audit_outbox AS outbox
      SET attempt = outbox.attempt + 1,
          next_attempt_at = now() + interval '30 seconds'
      FROM claimed
      WHERE outbox.id = claimed.id
      RETURNING outbox.id, outbox.event_type, outbox.aggregate_type,
        outbox.aggregate_id, outbox.payload_json, outbox.attempt
    `;
    return rows.map((row) => ({
      id: row.id,
      eventType: row.event_type,
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      payload: row.payload_json,
      attempt: row.attempt,
    }));
  }

  async markAuditOutboxPublished(id: number): Promise<void> {
    await this.client`
      UPDATE audit_outbox
      SET status = 'published', published_at = now()
      WHERE id = ${id} AND status = 'pending'
    `;
  }

  async markAuditOutboxFailed(id: number): Promise<void> {
    await this.client`
      UPDATE audit_outbox
      SET status = 'failed'
      WHERE id = ${id} AND status = 'pending'
    `;
  }

  async beginControllerMutation(
    input: ControllerMutationStart,
  ): Promise<ControllerMutationStartResult> {
    return this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(schema.controllerMutationRequests)
        .values({
          actorId: input.actorId,
          mutationType: input.mutationType,
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
          targetType: input.targetType,
          targetId: input.targetId,
          correlationId: input.correlationId,
        })
        .onConflictDoNothing({
          target: [
            schema.controllerMutationRequests.actorId,
            schema.controllerMutationRequests.mutationType,
            schema.controllerMutationRequests.idempotencyKey,
          ],
        })
        .returning();
      const row =
        created ??
        (
          await tx
            .select()
            .from(schema.controllerMutationRequests)
            .where(
              and(
                eq(schema.controllerMutationRequests.actorId, input.actorId),
                eq(
                  schema.controllerMutationRequests.mutationType,
                  input.mutationType,
                ),
                eq(
                  schema.controllerMutationRequests.idempotencyKey,
                  input.idempotencyKey,
                ),
              ),
            )
            .limit(1)
        )[0];
      if (!row) throw new Error("controller mutation ledger lookup failed");
      if (row.requestHash !== input.requestHash) return { state: "conflict" };
      if (!created && row.status === "succeeded")
        return {
          state: "replay",
          result: "succeeded",
          response: row.responseJson,
        };
      if (!created && row.status === "failed")
        return {
          state: "replay",
          result: "failed",
          ...(row.errorCode ? { errorCode: row.errorCode } : {}),
        };
      if (!created) return { state: "pending" };
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: input.actorId,
          actorLabel: input.actorLabel,
          source: "web",
          action: `controller.${input.mutationType}.requested`,
          targetType: input.targetType,
          targetId: input.targetId,
          result: "requested",
          requestId: input.requestId,
          correlationId: input.correlationId,
          metadataJson: { idempotencyKey: input.idempotencyKey },
          ipHash: input.ipHash,
          userAgentSummary: input.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("controller mutation intent audit failed");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: input.correlationId,
        },
      });
      return { state: "new" };
    });
  }

  async finishControllerMutation(
    input: ControllerMutationFinish,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(schema.controllerMutationRequests)
        .set({
          status: input.result,
          responseJson: input.response,
          errorCode: input.errorCode,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.controllerMutationRequests.actorId, input.actorId),
            eq(
              schema.controllerMutationRequests.mutationType,
              input.mutationType,
            ),
            eq(
              schema.controllerMutationRequests.idempotencyKey,
              input.idempotencyKey,
            ),
            eq(
              schema.controllerMutationRequests.requestHash,
              input.requestHash,
            ),
            eq(schema.controllerMutationRequests.status, "pending"),
          ),
        )
        .returning({ id: schema.controllerMutationRequests.id });
      if (updated.length !== 1)
        throw new Error("controller mutation ledger completion conflict");
      const [audit] = await tx
        .insert(schema.platformAuditEvents)
        .values({
          actorType: "user",
          actorId: input.actorId,
          actorLabel: input.actorLabel,
          source: "web",
          action: `controller.${input.mutationType}`,
          targetType: input.targetType,
          targetId: input.targetId,
          result: input.result,
          requestId: input.requestId,
          correlationId: input.correlationId,
          metadataJson: {
            idempotencyKey: input.idempotencyKey,
            ...(input.errorCode ? { errorCode: input.errorCode } : {}),
          },
          ipHash: input.ipHash,
          userAgentSummary: input.userAgentSummary,
        })
        .returning({ id: schema.platformAuditEvents.id });
      if (!audit) throw new Error("controller mutation result audit failed");
      await tx.insert(schema.auditOutbox).values({
        eventType: "platform.audit.created",
        aggregateType: "platform_audit_event",
        aggregateId: audit.id,
        payloadJson: {
          auditEventId: audit.id,
          correlationId: input.correlationId,
        },
      });
    });
  }
}
