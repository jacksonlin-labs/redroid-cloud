import { createHash, randomUUID } from "node:crypto";

import { PERMISSIONS, type LicensePayload } from "@redroid/shared";
import { afterAll, describe, expect, it } from "vitest";

import type { RequestEvidence } from "../auth/model.js";
import { isoTimestamp } from "../automation/timestamps.js";
import { PostgresAuthRepository } from "../db/postgres-auth-repository.js";
import { PostgresLicenseStore } from "../license/license-service.js";
import { MobileInboxService } from "./mobile-inbox.js";
import { PostgresPairingStore } from "./mobile-pairing.js";

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

const evidence: RequestEvidence = {
  requestId: "req-mobile-postgres",
  correlationId: "cor-mobile-postgres",
  ipHash: null,
  userAgentSummary: null,
};

function payload(licenseId: string): LicensePayload {
  return {
    schema: 1,
    licenseId,
    deploymentId: "11111111-1111-4111-8111-111111111111",
    customer: "Acme",
    edition: "standard",
    features: ["mobile"],
    maxInstances: 10,
    maxMobileDevices: 4,
    issuedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-06-01T00:00:00.000Z",
    supportUntil: "2027-01-01T00:00:00.000Z",
  };
}

suite("mobile and license stores on the shared Postgres client", () => {
  const repository = databaseUrl
    ? PostgresAuthRepository.connect(databaseUrl)
    : null;

  afterAll(async () => {
    await repository?.client.end();
  });

  it("round-trips pairing times, rejects an expired code, and redeems a code once", async () => {
    if (!repository || !databaseUrl) throw new Error("DATABASE_URL is required");
    const sql = repository.client;
    const pairings = new PostgresPairingStore(sql);
    const userId = randomUUID();
    const username = `pair-${userId}`;
    const sessionHash = createHash("sha256").update(userId).digest("hex");
    const now = new Date();
    const nowIso = now.toISOString();
    const laterIso = new Date(now.getTime() + 60 * 60_000).toISOString();
    await sql`
      INSERT INTO users (id, username, email, password_hash)
      VALUES (
        ${userId}, ${username}, ${`${username}@example.invalid`}, 'not-a-login'
      )
    `;
    const [session] = await sql<{ id: string }[]>`
      INSERT INTO web_sessions (
        token_hash, user_id, authz_version, csrf_secret_hash,
        recent_authentication_at, idle_expires_at, absolute_expires_at
      ) VALUES (
        ${sessionHash}, ${userId}, 1, ${sessionHash},
        ${nowIso}::timestamptz, ${laterIso}::timestamptz, ${laterIso}::timestamptz
      )
      RETURNING id
    `;
    if (!session) throw new Error("web session insert returned no row");
    const freshId = randomUUID();
    const otherId = randomUUID();
    const expiredId = randomUUID();
    const ancientId = randomUUID();
    const freshHash = createHash("sha256").update(freshId).digest();
    const otherHash = createHash("sha256").update(otherId).digest();
    try {
      await pairings.insert({
        id: freshId,
        codeHash: freshHash,
        userId,
        webSessionId: session.id,
        expiresAt: new Date(now.getTime() + 5 * 60_000),
      });
      await pairings.insert({
        id: otherId,
        codeHash: otherHash,
        userId,
        webSessionId: session.id,
        expiresAt: new Date(now.getTime() + 5 * 60_000),
      });
      await pairings.insert({
        id: expiredId,
        codeHash: createHash("sha256").update(expiredId).digest(),
        userId,
        webSessionId: session.id,
        expiresAt: new Date(now.getTime() - 60_000),
      });
      await pairings.insert({
        id: ancientId,
        codeHash: createHash("sha256").update(ancientId).digest(),
        userId,
        webSessionId: session.id,
        expiresAt: new Date(now.getTime() - 25 * 60 * 60_000),
      });
      const loaded = await pairings.get(freshId);
      expect(loaded?.expiresAt).toBeInstanceOf(Date);
      expect(loaded?.expiresAt.toISOString()).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      expect(await pairings.countPending(userId, now)).toBe(2);
      await pairings.purge(now);
      expect(await pairings.get(ancientId)).toBeNull();
      expect(await pairings.get(freshId)).not.toBeNull();
      expect(
        await pairings.redeem(
          createHash("sha256").update(expiredId).digest(),
          now,
          "Old",
          async () => undefined,
        ),
      ).toBe("invalid");
      const races = await Promise.all([
        pairings.redeem(freshHash, now, "Pixel", async () => undefined),
        pairings.redeem(freshHash, now, "Pixel", async () => undefined),
      ]);
      expect(races.filter((row) => row !== "invalid")).toHaveLength(1);
      const winner = races.find((row) => row !== "invalid");
      if (!winner) throw new Error("redeem did not win");
      expect(winner.consumedAt).toBeInstanceOf(Date);
      expect(winner.consumedAt?.toISOString()).toBe(now.toISOString());
      expect(
        await pairings.redeem(freshHash, now, "Pixel", async () => undefined),
      ).toBe("invalid");
    } finally {
      await sql`DELETE FROM mobile_pairings WHERE user_id = ${userId}`;
      await sql`DELETE FROM web_sessions WHERE user_id = ${userId}`;
      await sql`DELETE FROM users WHERE id = ${userId}`;
    }
  });

  it("keeps one active license and counts unexpired mobile devices", async () => {
    if (!repository || !databaseUrl) throw new Error("DATABASE_URL is required");
    const sql = repository.client;
    const licenses = new PostgresLicenseStore(sql);
    const userId = randomUUID();
    const username = `lic-${userId}`;
    const now = new Date();
    const future = new Date(now.getTime() + 86_400_000).toISOString();
    const past = new Date(now.getTime() - 86_400_000).toISOString();
    const locked = await sql.reserve();
    await locked`SELECT pg_advisory_lock(hashtext('redroid-cloud:license-active'))`;
    const previous = await sql<{ id: string }[]>`
      SELECT id FROM platform_licenses WHERE active = true
    `;
    await sql`
      INSERT INTO users (id, username, email, password_hash)
      VALUES (
        ${userId}, ${username}, ${`${username}@example.invalid`}, 'not-a-login'
      )
    `;
    const firstId = randomUUID();
    const secondId = randomUUID();
    const liveHash = createHash("sha256").update(`live-${userId}`).digest("hex");
    const oldHash = createHash("sha256").update(`old-${userId}`).digest("hex");
    const revokedHash = createHash("sha256").update(`revoked-${userId}`).digest("hex");
    try {
      await licenses.replaceActive({
        payload: payload(firstId),
        signature: "first-signature",
        importedBy: userId,
        actorLabel: username,
        evidence,
      });
      await licenses.replaceActive({
        payload: payload(secondId),
        signature: "second-signature",
        importedBy: userId,
        actorLabel: username,
        evidence,
      });
      const active = await licenses.loadActive();
      expect(active?.licenseId).toBe(secondId);
      expect(active?.importedAt).toBeInstanceOf(Date);
      expect(active?.importedAt.toISOString()).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      const [raw] = await sql<{ imported_at: Date | string }[]>`
        SELECT imported_at FROM platform_licenses WHERE license_id = ${secondId}
      `;
      expect(raw).toBeDefined();
      expect(new Date(isoTimestamp(raw?.imported_at ?? "")).toISOString()).toBe(
        active?.importedAt.toISOString(),
      );
      const rows = await sql<{ active: boolean }[]>`
        SELECT active FROM platform_licenses
        WHERE license_id = ${firstId} OR license_id = ${secondId}
      `;
      expect(rows.filter((row) => row.active)).toHaveLength(1);
      await sql`
        INSERT INTO api_tokens (
          user_id, name, token_prefix, token_hash, scopes, expires_at
        ) VALUES
          (${userId}, 'mobile:android:Pixel', 'rdp_live', ${liveHash}, '[]'::jsonb, ${future}::timestamptz),
          (${userId}, 'mobile:android:Old', 'rdp_old', ${oldHash}, '[]'::jsonb, ${past}::timestamptz),
          (${userId}, 'mobile:android:Gone', 'rdp_gone', ${revokedHash}, '[]'::jsonb, ${future}::timestamptz)
      `;
      await sql`
        UPDATE api_tokens SET revoked_at = ${now.toISOString()}::timestamptz
        WHERE token_hash = ${revokedHash}
      `;
      expect(await licenses.countMobileDevices(now)).toBe(1);
      const listed = await repository.listMobileDevices(userId);
      expect(listed.map((row) => row.name).sort()).toEqual([
        "mobile:android:Old",
        "mobile:android:Pixel",
      ]);
      for (const row of listed) {
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.createdAt.toISOString()).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        );
        expect(row.expiresAt).toBeInstanceOf(Date);
        expect(row.expiresAt?.toISOString()).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        );
      }
      const pixel = listed.find((row) => row.name === "mobile:android:Pixel");
      if (!pixel) throw new Error("live mobile device was not listed");
      await repository.revokeMobileApiToken(pixel.id);
      expect(
        (await repository.listMobileDevices(userId)).some((row) => row.id === pixel.id),
      ).toBe(false);
    } finally {
      await sql`DELETE FROM audit_outbox WHERE aggregate_id IN (
        SELECT id::text FROM platform_audit_events WHERE actor_id = ${userId}
      )`;
      await sql`DELETE FROM platform_audit_events WHERE actor_id = ${userId}`;
      await sql`DELETE FROM api_tokens WHERE user_id = ${userId}`;
      await sql`
        DELETE FROM platform_licenses
        WHERE license_id = ${firstId} OR license_id = ${secondId}
      `;
      if (previous[0]) {
        await sql`UPDATE platform_licenses SET active = false WHERE active = true`;
        await sql`UPDATE platform_licenses SET active = true WHERE id = ${previous[0].id}`;
      }
      await sql`DELETE FROM users WHERE id = ${userId}`;
      await locked`SELECT pg_advisory_unlock(hashtext('redroid-cloud:license-active'))`;
      locked.release();
    }
  });

  it("filters inbox items with since after reading job times from Postgres", async () => {
    if (!repository || !databaseUrl) throw new Error("DATABASE_URL is required");
    const sql = repository.client;
    const userId = randomUUID();
    const username = `inbox-${userId}`;
    const now = new Date("2026-09-27T08:00:00.000Z");
    const older = new Date(now.getTime() - 2 * 60 * 60_000).toISOString();
    const newer = new Date(now.getTime() - 60_000).toISOString();
    const since = new Date(now.getTime() - 30 * 60_000).toISOString();
    await sql`
      INSERT INTO users (id, username, email, password_hash)
      VALUES (
        ${userId}, ${username}, ${`${username}@example.invalid`}, 'not-a-login'
      )
    `;
    const olderId = randomUUID();
    const newerId = randomUUID();
    try {
      await sql`
        INSERT INTO automation_jobs (
          id, actor_user_id, owner_user_id, status, action_json, finished_at
        ) VALUES
          (
            ${olderId}, ${userId}, ${userId}, 'succeeded',
            '{"kind":"note"}'::jsonb, ${older}::timestamptz
          ),
          (
            ${newerId}, ${userId}, ${userId}, 'succeeded',
            '{"kind":"note"}'::jsonb, ${newer}::timestamptz
          )
      `;
      const rows = await sql<
        { id: string; status: string; actor_user_id: string; finished_at: Date | string }[]
      >`
        SELECT id, status, actor_user_id, finished_at
        FROM automation_jobs
        WHERE id = ${olderId} OR id = ${newerId}
      `;
      const inbox = new MobileInboxService({
        now: () => now,
        jobs: async () =>
          rows.map((row) => ({
            id: row.id,
            status: row.status,
            actorUserId: row.actor_user_id,
            finishedAt: isoTimestamp(row.finished_at),
          })),
      });
      const listed = await inbox.list({
        userId,
        permissions: [PERMISSIONS.AUTOMATION_JOB_VIEW],
        since,
      });
      expect(listed.items.map((item) => item.id)).toEqual([`job:${newerId}`]);
      expect(listed.items[0]?.createdAt).toBe(newer);
    } finally {
      await sql`DELETE FROM automation_jobs WHERE actor_user_id = ${userId}`;
      await sql`DELETE FROM users WHERE id = ${userId}`;
    }
  });
});
