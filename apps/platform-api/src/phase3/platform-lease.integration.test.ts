import { createHash, randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { PostgresAuthRepository } from "../db/postgres-auth-repository.js";
import { Phase3Repository } from "./repository.js";

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

// SR-T28, 03 §8.2: a user created after the lease switch has no STF shadow
// identity; their control session must still exist in every query. SR-T39
// dropped the identity table, so no query joins it any more.
suite("platform-only control sessions, bindings and ADB keys", () => {
  const auth = databaseUrl ? PostgresAuthRepository.connect(databaseUrl) : null;
  const users: string[] = [];
  const bindings: string[] = [];

  afterAll(async () => {
    if (auth) {
      const sql = auth.client;
      await sql`
        DELETE FROM control_tickets t USING control_session_records c
        WHERE t.session_record_id = c.id AND c.user_id = ANY(${users})
      `;
      await sql`DELETE FROM control_session_records WHERE user_id = ANY(${users})`;
      await sql`DELETE FROM adb_public_keys WHERE user_id = ANY(${users})`;
      await sql`DELETE FROM web_sessions WHERE user_id = ANY(${users})`;
      await sql`DELETE FROM user_roles WHERE user_id = ANY(${users})`;
      await sql`DELETE FROM users WHERE id = ANY(${users})`;
      await sql`DELETE FROM device_bindings WHERE id = ANY(${bindings})`;
    }
    await auth?.client.end();
  });

  const newUser = async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const sql = auth.client;
    const id = randomUUID();
    users.push(id);
    await sql`
      INSERT INTO users (id, username, email, password_hash)
      VALUES (${id}, ${`t28-${id}`}, ${`t28-${id}@example.invalid`}, 'not-a-login')
    `;
    await sql`
      INSERT INTO user_roles (user_id, role_id)
      SELECT ${id}, r.id FROM roles r WHERE r.code = 'super_admin'
    `;
    const hash = createHash("sha256").update(id).digest("hex");
    const later = new Date(Date.now() + 60 * 60_000).toISOString();
    const [web] = await sql<{ id: string }[]>`
      INSERT INTO web_sessions (
        token_hash, user_id, authz_version, csrf_secret_hash,
        recent_authentication_at, idle_expires_at, absolute_expires_at
      ) VALUES (
        ${hash}, ${id}, 1, ${hash}, now(), ${later}::timestamptz, ${later}::timestamptz
      )
      RETURNING id
    `;
    return { id, webSessionId: web!.id };
  };

  it("reserves, activates and validates a control session", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const instanceId = `t28-${randomUUID()}`;
    const binding = await repository.upsertBinding({
      controllerInstanceId: instanceId,
      logicalSerial: instanceId,
      adbSerial: `127.0.0.1:${randomUUID()}`,
      controllerSeenAt: new Date(),
      adbSeenAt: null,
      status: "active",
    });
    bindings.push(binding.id);
    const user = await newUser();
    const reserved = await repository.reserveControl({
      userId: user.id,
      webSessionId: user.webSessionId,
      binding,
    });
    expect(reserved.adbSerial).toBe(binding.adbSerial);
    const active = await repository.markControlActive(
      reserved.id,
      `native:${randomUUID()}`,
    );
    expect(active.status).toBe("active");
    const permissions = await repository.validateControlGrant({
      sessionId: active.id,
      webSessionId: user.webSessionId,
      userId: user.id,
      authzVersion: 1,
      instanceId,
      serial: binding.adbSerial,
    });
    expect(permissions.length).toBeGreaterThan(0);

    // A second user on the same device gets CONTROL_SESSION_ACTIVE: the
    // platform lease is this one active row per binding.
    const second = await newUser();
    await expect(
      repository.reserveControl({
        userId: second.id,
        webSessionId: second.webSessionId,
        binding,
      }),
    ).rejects.toThrow("CONTROL_SESSION_ACTIVE");
  });

  // SR-T38: the consumed ticket names the user and the device only; the STF
  // shadow identity columns are no longer read.
  it("consumes a ticket into a grant without an identity, once", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const instanceId = `t38-${randomUUID()}`;
    const binding = await repository.upsertBinding({
      controllerInstanceId: instanceId,
      logicalSerial: instanceId,
      adbSerial: `127.0.0.1:${randomUUID()}`,
      controllerSeenAt: new Date(),
      adbSeenAt: null,
      status: "active",
    });
    bindings.push(binding.id);
    const user = await newUser();
    const reserved = await repository.reserveControl({
      userId: user.id,
      webSessionId: user.webSessionId,
      binding,
    });
    await repository.markControlActive(reserved.id, `native:${randomUUID()}`);
    const ticketHash = createHash("sha256").update(randomUUID()).digest("hex");
    await repository.createTicket({
      sessionId: reserved.id,
      webSessionId: user.webSessionId,
      ticketHash,
      capabilities: ["screen", "input"],
      authzVersion: 1,
      correlationId: "t38-consume",
      expiresAt: new Date(Date.now() + 30_000),
    });
    const webTokenHash = createHash("sha256").update(user.id).digest("hex");
    const consumed = await repository.consumeTicket(
      ticketHash,
      reserved.id,
      webTokenHash,
    );
    expect(Object.keys(consumed).sort()).toEqual([
      "authzVersion",
      "capabilities",
      "controlSessionId",
      "correlationId",
      "expiresAt",
      "instanceId",
      "serial",
      "userId",
      "webSessionId",
    ]);
    expect(consumed).toMatchObject({
      controlSessionId: reserved.id,
      userId: user.id,
      instanceId,
      serial: binding.adbSerial,
      capabilities: ["screen", "input"],
    });
    expect(consumed.expiresAt).toBeInstanceOf(Date);
    await expect(
      repository.consumeTicket(ticketHash, reserved.id, webTokenHash),
    ).rejects.toThrow();
  });

  // SR-T39, 03 §8.3: adb_serial is the binding's only serial column and
  // adb_seen_at (was stf_seen_at) records when the bridge last saw it.
  it("keeps the ADB serial and its sighting on the binding", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const serial = `127.0.0.1:${randomUUID()}`;
    const seen = new Date("2026-10-04T01:02:03.000Z");
    const firstId = `t39-${randomUUID()}`;
    const first = await repository.upsertBinding({
      controllerInstanceId: firstId,
      logicalSerial: firstId,
      adbSerial: serial,
      controllerSeenAt: new Date(),
      adbSeenAt: seen,
      status: "active",
    });
    bindings.push(first.id);
    expect(first.adbSerial).toBe(serial);
    const [stored] = await auth.client<
      { adb_serial: string; adb_seen_at: string | Date }[]
    >`SELECT adb_serial, adb_seen_at FROM device_bindings WHERE id = ${first.id}`;
    expect(stored!.adb_serial).toBe(serial);
    expect(new Date(stored!.adb_seen_at).toISOString()).toBe(
      seen.toISOString(),
    );
    expect((await repository.mapSerials([serial])).get(serial)?.id).toBe(
      first.id,
    );

    // The serial moves to another instance: the old binding is tombstoned.
    const secondId = `t39-${randomUUID()}`;
    const second = await repository.upsertBinding({
      controllerInstanceId: secondId,
      logicalSerial: secondId,
      adbSerial: serial,
      controllerSeenAt: new Date(),
      adbSeenAt: null,
      status: "active",
    });
    bindings.push(second.id);
    const [old] = await auth.client<
      { adb_serial: string; binding_status: string }[]
    >`SELECT adb_serial, binding_status FROM device_bindings WHERE id = ${first.id}`;
    expect(old).toEqual({
      adb_serial: `retired:${first.id}`,
      binding_status: "detached",
    });
    expect((await repository.mapSerials([serial])).get(serial)?.id).toBe(
      second.id,
    );
  });

  // SR-T39: the platform is the only key store, so a key is synced when it
  // is stored, a key re-added after a delete included.
  it("stores ADB keys as synced, also when re-added", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const user = await newUser();
    const input = {
      userId: user.id,
      title: "laptop",
      fingerprint: `SHA256:${randomUUID()}`,
      publicKey: "QAAAAA== t39@example.invalid",
    };
    const added = await repository.addAdbPublicKey(input);
    expect(added.syncStatus).toBe("synced");
    await repository.deleteAdbPublicKey(added.id);
    expect(await repository.listAdbPublicKeys(user.id)).toEqual([]);
    const again = await repository.addAdbPublicKey({
      ...input,
      title: "again",
    });
    expect(again).toMatchObject({ id: added.id, syncStatus: "synced" });
    expect(await repository.listAdbPublicKeys(user.id)).toMatchObject([
      { id: added.id, title: "again", syncStatus: "synced" },
    ]);
  });

  // SR-T37: group members are checked against users, not shadow identities.
  it("names an active platform user as a group member", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const member = await newUser();
    const disabled = await newUser();
    await auth.client`UPDATE users SET status = 'disabled' WHERE id = ${disabled.id}`;
    const found = await repository.mapUsers([
      member.id,
      disabled.id,
      randomUUID(),
    ]);
    expect([...found.keys()]).toEqual([member.id]);
    expect(found.get(member.id)).toMatchObject({
      id: member.id,
      username: `t28-${member.id}`,
      status: "active",
    });
  });
});
