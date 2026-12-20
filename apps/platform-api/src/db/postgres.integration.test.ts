import { randomUUID } from "node:crypto";
import {
  loginEventSummarySchema,
  permissionSummarySchema,
} from "@redroid/shared";

import { describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashOpaqueSecret, hashPassword } from "../auth/crypto.js";
import type { RequestEvidence } from "../auth/model.js";
import { AuthService } from "../auth/service.js";
import { PostgresAuthRepository } from "./postgres-auth-repository.js";

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

suite("Phase 1 real PostgreSQL session integration", () => {
  it("persists only hashed session material and revokes logout with audit/outbox", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const repository = PostgresAuthRepository.connect(databaseUrl);
    try {
      const app = createPlatformApp({
        authService: new AuthService(repository, {
          idleTtlMs: 30 * 60_000,
          absoluteTtlMs: 8 * 60 * 60_000,
          loginRateLimitWindowMs: 15 * 60_000,
          loginRateLimitMaxAttempts: 5,
          loginRateLimitBlockMs: 15 * 60_000,
        }),
        operations: repository,
        allowedOrigins: ["https://platform.test"],
        allowedHosts: ["platform.test"],
      });
      const readiness = await app.request("https://platform.test/health/ready");
      expect(readiness.status, await readiness.clone().text()).toBe(200);
      const readinessBody = (await readiness.json()) as {
        activeSuperAdminCount: number;
      };
      expect(readinessBody).toMatchObject({
        status: "ready",
        migrationCount: 4,
        permissionCount: 104,
        roleCount: 6,
        menuCount: 21,
      });
      expect(readinessBody.activeSuperAdminCount).toBeGreaterThanOrEqual(1);
      const metrics = await app.request("https://platform.test/metrics");
      expect(metrics.status).toBe(200);
      expect(await metrics.text()).toContain(
        "redroid_cloud_database_metrics_available 1",
      );
      const before = await repository.client<
        { audit_count: number; outbox_count: number }[]
      >`
        SELECT
          (SELECT count(*)::int FROM platform_audit_events WHERE action IN ('auth.login', 'auth.logout')) AS audit_count,
          (SELECT count(*)::int FROM audit_outbox) AS outbox_count
      `;
      const wildcardLogin = await app.request(
        "https://platform.test/api/v1/auth/login",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Origin: "https://platform.test",
          },
          body: JSON.stringify({
            account: "%",
            password: "correct horse battery staple",
          }),
        },
      );
      expect(wildcardLogin.status, await wildcardLogin.clone().text()).toBe(
        401,
      );
      const login = await app.request(
        "https://platform.test/api/v1/auth/login",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Origin: "https://platform.test",
          },
          body: JSON.stringify({
            account: "PHASE1-ADMIN",
            password: "correct horse battery staple",
          }),
        },
      );
      expect(login.status, await login.clone().text()).toBe(200);
      const cookie =
        (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
      const sessionResponse = await app.request(
        "https://platform.test/api/v1/auth/session",
        { headers: { Cookie: cookie } },
      );
      const sessionBody = (await sessionResponse.json()) as {
        data: { csrfToken: string };
      };
      const logout = await app.request(
        "https://platform.test/api/v1/auth/logout",
        {
          method: "POST",
          headers: {
            Cookie: cookie,
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-CSRF-Token": sessionBody.data.csrfToken,
          },
          body: "{}",
        },
      );
      expect(logout.status).toBe(200);
      const rows = await repository.client<
        { token_hash: string; csrf_secret_hash: string; revoked: boolean }[]
      >`
        SELECT token_hash, csrf_secret_hash, revoked_at IS NOT NULL AS revoked
        FROM web_sessions ORDER BY created_at DESC LIMIT 1
      `;
      expect(rows[0]?.token_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(rows[0]?.csrf_secret_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(rows[0]?.revoked).toBe(true);
      const audit = await repository.client<
        { audit_count: number; outbox_count: number }[]
      >`
        SELECT
          (SELECT count(*)::int FROM platform_audit_events WHERE action IN ('auth.login', 'auth.logout')) AS audit_count,
          (SELECT count(*)::int FROM audit_outbox) AS outbox_count
      `;
      expect(audit[0]?.audit_count).toBe((before[0]?.audit_count ?? 0) + 2);
      expect(audit[0]?.outbox_count).toBe((before[0]?.outbox_count ?? 0) + 2);
    } finally {
      await repository.client.end();
    }
  });

  it("converges user, role, menu, rate-limit, cleanup, audit and outbox mutations", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const repository = PostgresAuthRepository.connect(databaseUrl);
    const evidence: RequestEvidence = {
      requestId: "postgres-phase1-mutation",
      correlationId: "postgres-phase1-mutation",
      ipHash: hashOpaqueSecret("127.0.0.1"),
      userAgentSummary: "vitest",
    };
    try {
      const admin = await repository.findUserByAccount("phase1-admin");
      if (!admin) throw new Error("phase1-admin seed is required");
      const passwordHash = await hashPassword("target horse battery staple");
      const [target] = await repository.client<
        { id: string; authz_version: number }[]
      >`
        INSERT INTO users (username, email, password_hash, status, password_change_required)
        VALUES ('phase1-postgres-target', 'phase1-postgres-target@example.invalid', ${passwordHash}, 'active', false)
        ON CONFLICT (username) DO UPDATE SET
          email = EXCLUDED.email,
          password_hash = EXCLUDED.password_hash,
          status = 'active',
          password_change_required = false,
          authz_version = users.authz_version + 1,
          updated_at = now()
        RETURNING id, authz_version
      `;
      if (!target) throw new Error("target user insert returned no row");
      await repository.client`
        INSERT INTO user_roles (user_id, role_id)
        SELECT ${target.id}, id FROM roles WHERE code = 'platform_admin'
        ON CONFLICT DO NOTHING
      `;
      const targetUser = await repository.findUserByAccount(
        "phase1-postgres-target",
      );
      if (!targetUser) throw new Error("target user hydration failed");
      const now = new Date();
      const storedSession = await repository.createSession({
        accountHash: hashOpaqueSecret(targetUser.username),
        tokenHash: hashOpaqueSecret(
          `phase1-postgres-target-token:${randomUUID()}`,
        ),
        csrfSecretHash: hashOpaqueSecret("phase1-postgres-target-csrf"),
        user: targetUser,
        scopes: null,
        previousTokenHash: null,
        now,
        idleExpiresAt: new Date(now.getTime() + 60_000),
        absoluteExpiresAt: new Date(now.getTime() + 120_000),
        evidence,
      });

      const role = (await repository.listRoles()).find(
        ({ code }) => code === "platform_admin",
      );
      if (!role) throw new Error("platform_admin role is required");
      await repository.updateRole(
        admin,
        role.id,
        { status: "disabled" },
        evidence,
      );
      const afterRoleMutation = await repository.findUserByAccount(
        "phase1-postgres-target",
      );
      expect(afterRoleMutation?.authzVersion).toBeGreaterThan(
        storedSession.authzVersion,
      );
      expect(afterRoleMutation?.permissions).toEqual([]);
      await repository.updateRole(
        admin,
        role.id,
        { status: "active" },
        evidence,
      );

      const menu = (await repository.listMenus()).find(
        ({ nameKey }) => nameKey === "nav.users",
      );
      if (!menu) throw new Error("nav.users menu is required");
      await repository.updateMenu(admin, menu.id, { visible: false }, evidence);
      expect(
        (await repository.listMenus()).find(({ id }) => id === menu.id)
          ?.visible,
      ).toBe(false);
      await repository.updateMenu(admin, menu.id, { visible: true }, evidence);

      await repository.resetUserPassword(
        admin,
        target.id,
        await hashPassword("temporary horse battery staple"),
        "phase1 integration reset",
        evidence,
      );
      const resetSession = await repository.findSessionByTokenHash(
        storedSession.tokenHash,
      );
      expect(resetSession?.session.revokeReason).toBe("password_reset");
      expect(
        (await repository.findUserByAccount("phase1-postgres-target"))
          ?.passwordChangeRequired,
      ).toBe(true);
      await repository.disableUser(
        admin,
        target.id,
        "phase1 integration disable",
        evidence,
      );
      expect(
        (await repository.findUserByAccount("phase1-postgres-target"))?.status,
      ).toBe("disabled");
      await repository.enableUser(
        admin,
        target.id,
        "phase1 integration enable",
        evidence,
      );
      expect(
        (await repository.findUserByAccount("phase1-postgres-target"))?.status,
      ).toBe("active");
      await repository.assignUserRoles(admin, target.id, [role.id], evidence);
      expect(
        (await repository.findUserByAccount("phase1-postgres-target"))?.roles,
      ).toEqual(["platform_admin"]);
      await repository.deleteUser(
        admin,
        target.id,
        "phase1 integration delete",
        evidence,
      );
      const [deletedTarget] = await repository.client<
        { status: string; role_count: number }[]
      >`
        SELECT u.status, (SELECT count(*)::int FROM user_roles ur WHERE ur.user_id = u.id) AS role_count
        FROM users u WHERE u.id = ${target.id}
      `;
      expect(deletedTarget).toEqual({ status: "deleted", role_count: 0 });
      expect((await repository.listAuditEvents()).length).toBeGreaterThan(0);
      const loginEvents = await repository.listLoginEvents();
      expect(loginEvents.length).toBeGreaterThan(0);
      expect(() =>
        loginEvents.map((event) => loginEventSummarySchema.parse(event)),
      ).not.toThrow();
      expect(loginEvents[0]).not.toHaveProperty("username");

      const permissionCode = `system:phase1-${randomUUID().slice(0, 8)}:view`;
      const createdPermission = await repository.createPermission(
        admin,
        {
          code: permissionCode,
          name: "Phase 1 integration permission",
          description: null,
        },
        evidence,
      );
      expect(permissionSummarySchema.parse(createdPermission).code).toBe(
        permissionCode,
      );
      await repository.client`
        DELETE FROM permissions WHERE code = ${permissionCode}
      `;

      const rateKeys = [
        hashOpaqueSecret("account:phase1-rate-limit"),
        hashOpaqueSecret("ip:phase1-rate-limit"),
      ];
      await repository.client`
        DELETE FROM login_rate_limits
        WHERE key_hash IN ${repository.client(rateKeys)}
      `;
      expect(
        await repository.consumeLoginRateLimit(
          rateKeys,
          now,
          60_000,
          2,
          60_000,
        ),
      ).toBeNull();
      expect(
        await repository.consumeLoginRateLimit(
          rateKeys,
          now,
          60_000,
          2,
          60_000,
        ),
      ).toBeNull();
      expect(
        await repository.consumeLoginRateLimit(
          rateKeys,
          now,
          60_000,
          2,
          60_000,
        ),
      ).not.toBeNull();
      const rateRows = await repository.client<
        { key_hash: string; attempts: number }[]
      >`SELECT key_hash, attempts FROM login_rate_limits WHERE key_hash IN ${repository.client(rateKeys)}`;
      expect(rateRows).toHaveLength(2);
      expect(
        rateRows.every(({ key_hash }) => /^[a-f0-9]{64}$/.test(key_hash)),
      ).toBe(true);
      await repository.client`
        UPDATE login_rate_limits SET updated_at = now() - interval '2 days'
        WHERE key_hash IN ${repository.client(rateKeys)}
      `;
      const deletedSessions = await repository.cleanupSessions(
        new Date(Date.now() + 24 * 60 * 60_000),
      );
      expect(deletedSessions).toBeGreaterThan(0);
      const cleanedRates = await repository.client<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM login_rate_limits WHERE key_hash IN ${repository.client(rateKeys)}`;
      expect(cleanedRates[0]?.count).toBe(0);

      const evidenceRows = await repository.client<
        { action: string; outbox_count: number }[]
      >`
        SELECT a.action, count(o.id)::int AS outbox_count
        FROM platform_audit_events a
        LEFT JOIN audit_outbox o ON o.aggregate_id = a.id::text
        WHERE a.request_id = ${evidence.requestId}
        GROUP BY a.action
      `;
      expect(new Set(evidenceRows.map(({ action }) => action))).toEqual(
        new Set([
          "auth.login",
          "system.role.updated",
          "system.menu.updated",
          "system.permission.created",
          "system.user.password-reset",
          "system.user.disabled",
          "system.user.enabled",
          "system.user.roles-assigned",
          "system.user.deleted",
        ]),
      );
      expect(evidenceRows.every(({ outbox_count }) => outbox_count > 0)).toBe(
        true,
      );
    } finally {
      await repository.client.end();
    }
  });

  it("persists and serializes the Phase 2 Controller mutation ledger with exactly-once audit/outbox completion", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const firstRepository = PostgresAuthRepository.connect(databaseUrl);
    const secondRepository = PostgresAuthRepository.connect(databaseUrl);
    const correlationId = `postgres-controller-${randomUUID()}`;
    try {
      const actor = await firstRepository.findUserByAccount("phase1-admin");
      if (!actor) throw new Error("phase1-admin seed is required");
      const input = {
        actorId: actor.id,
        actorLabel: actor.username,
        mutationType: "instance.stop",
        idempotencyKey: `postgres-stop-${randomUUID()}`,
        requestHash: "a".repeat(64),
        targetType: "instance",
        targetId: "postgres-fixture-instance",
        requestId: correlationId,
        correlationId,
        ipHash: hashOpaqueSecret("127.0.0.1"),
        userAgentSummary: "vitest",
      };
      const attempts = await Promise.all([
        firstRepository.beginControllerMutation(input),
        secondRepository.beginControllerMutation(input),
      ]);
      expect(attempts.map(({ state }) => state).sort()).toEqual([
        "new",
        "pending",
      ]);
      expect(
        await firstRepository.beginControllerMutation({
          ...input,
          requestHash: "b".repeat(64),
        }),
      ).toEqual({ state: "conflict" });
      await firstRepository.finishControllerMutation({
        ...input,
        result: "succeeded",
        response: { operationId: "postgres-fixture-operation" },
      });
      expect(await secondRepository.beginControllerMutation(input)).toEqual({
        state: "replay",
        result: "succeeded",
        response: { operationId: "postgres-fixture-operation" },
      });
      await expect(
        secondRepository.finishControllerMutation({
          ...input,
          result: "succeeded",
          response: { operationId: "duplicate" },
        }),
      ).rejects.toThrow("controller mutation ledger completion conflict");
      const evidence = await firstRepository.client<
        { action: string; result: string; outbox_count: number }[]
      >`
        SELECT a.action, a.result, count(o.id)::int AS outbox_count
        FROM platform_audit_events a
        LEFT JOIN audit_outbox o ON o.aggregate_id = a.id::text
        WHERE a.correlation_id = ${correlationId}
        GROUP BY a.id, a.action, a.result
        ORDER BY a.action
      `;
      expect(evidence).toEqual([
        {
          action: "controller.instance.stop",
          result: "succeeded",
          outbox_count: 1,
        },
        {
          action: "controller.instance.stop.requested",
          result: "requested",
          outbox_count: 1,
        },
      ]);
    } finally {
      await Promise.all([
        firstRepository.client.end(),
        secondRepository.client.end(),
      ]);
    }
  });

  it("serializes concurrent attempts to disable the last two super administrators", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const firstRepository = PostgresAuthRepository.connect(databaseUrl);
    const secondRepository = PostgresAuthRepository.connect(databaseUrl);
    try {
      const firstAdmin =
        await firstRepository.findUserByAccount("phase1-admin");
      if (!firstAdmin) throw new Error("phase1-admin seed is required");
      const passwordHash = await hashPassword("second admin battery staple");
      const [secondRow] = await firstRepository.client<{ id: string }[]>`
        INSERT INTO users (username, email, password_hash, status, password_change_required)
        VALUES (
          'phase1-second-admin',
          'phase1-second-admin@example.invalid',
          ${passwordHash},
          'active',
          false
        )
        ON CONFLICT (username) DO UPDATE SET
          email = EXCLUDED.email,
          password_hash = EXCLUDED.password_hash,
          status = 'active',
          password_change_required = false,
          authz_version = users.authz_version + 1,
          updated_at = now()
        RETURNING id
      `;
      if (!secondRow) throw new Error("second admin insert returned no row");
      await firstRepository.client`
        INSERT INTO user_roles (user_id, role_id)
        SELECT ${secondRow.id}, id FROM roles WHERE code = 'super_admin'
        ON CONFLICT DO NOTHING
      `;
      await firstRepository.client`
        UPDATE users SET status = 'active', updated_at = now()
        WHERE id IN (${firstAdmin.id}, ${secondRow.id})
      `;
      const secondAdmin = await secondRepository.findUserByAccount(
        "phase1-second-admin",
      );
      if (!secondAdmin) throw new Error("second admin hydration failed");
      const firstEvidence: RequestEvidence = {
        requestId: "postgres-disable-first-admin",
        correlationId: "postgres-disable-first-admin",
        ipHash: null,
        userAgentSummary: "vitest",
      };
      const secondEvidence: RequestEvidence = {
        requestId: "postgres-disable-second-admin",
        correlationId: "postgres-disable-second-admin",
        ipHash: null,
        userAgentSummary: "vitest",
      };
      const results = await Promise.allSettled([
        firstRepository.disableUser(
          firstAdmin,
          secondAdmin.id,
          "concurrent invariant test",
          firstEvidence,
        ),
        secondRepository.disableUser(
          secondAdmin,
          firstAdmin.id,
          "concurrent invariant test",
          secondEvidence,
        ),
      ]);
      expect(
        results.filter(({ status }) => status === "fulfilled"),
      ).toHaveLength(1);
      const failures = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]?.reason).toMatchObject({
        message: "LAST_SUPER_ADMIN_REQUIRED",
      });
      const [active] = await firstRepository.client<{ count: number }[]>`
        SELECT count(DISTINCT u.id)::int AS count
        FROM users u
        JOIN user_roles ur ON ur.user_id = u.id
        JOIN roles r ON r.id = ur.role_id
        WHERE u.status = 'active'
          AND r.status = 'active'
          AND r.code = 'super_admin'
      `;
      expect(active?.count).toBe(1);
      await firstRepository.client`
        UPDATE users SET status = 'active', updated_at = now()
        WHERE id IN (${firstAdmin.id}, ${secondRow.id})
      `;
    } finally {
      await Promise.all([
        firstRepository.client.end(),
        secondRepository.client.end(),
      ]);
    }
  });
});
