import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { PostgresAuthRepository } from "../db/postgres-auth-repository.js";
import { Phase3Repository } from "./repository.js";

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

// A range nothing else on a shared test database uses.
const RANGE = { min: 64_001, max: 64_002 };

suite("remote-ADB port allocation (SR-T27, 03 §8.1)", () => {
  const auth = databaseUrl ? PostgresAuthRepository.connect(databaseUrl) : null;
  const created: string[] = [];

  afterAll(async () => {
    if (auth && created.length > 0)
      await auth.client`DELETE FROM device_bindings WHERE id = ANY(${created})`;
    await auth?.client.end();
  });

  const binding = async (repository: Phase3Repository) => {
    const instanceId = `sr-t27-${randomUUID()}`;
    const row = await repository.upsertBinding({
      controllerInstanceId: instanceId,
      logicalSerial: instanceId,
      adbSerial: `127.0.0.1:${randomUUID()}`,
      controllerSeenAt: new Date(),
      adbSeenAt: null,
      status: "active",
    });
    created.push(row.id);
    return { ...row, instanceId };
  };

  it("allocates the lowest free port, keeps it, and runs out cleanly", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const [a, b, c] = [
      await binding(repository),
      await binding(repository),
      await binding(repository),
    ];
    await expect(repository.allocateRemoteAdbPort(a.id, RANGE)).resolves.toBe(
      64_001,
    );
    // Kept across calls (another session on the same device).
    await expect(repository.allocateRemoteAdbPort(a.id, RANGE)).resolves.toBe(
      64_001,
    );
    await expect(repository.allocateRemoteAdbPort(b.id, RANGE)).resolves.toBe(
      64_002,
    );
    await expect(
      repository.allocateRemoteAdbPort(c.id, RANGE),
    ).resolves.toBeNull();
    const stored = await repository.getBindingForInstance(a.instanceId);
    expect(stored?.remoteAdbPort).toBe(64_001);
  });

  it("gives the port back when the binding is detached", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const holder = await binding(repository);
    const waiting = await binding(repository);
    const range = { min: 64_010, max: 64_010 };
    await expect(
      repository.allocateRemoteAdbPort(holder.id, range),
    ).resolves.toBe(64_010);
    await expect(
      repository.allocateRemoteAdbPort(waiting.id, range),
    ).resolves.toBeNull();
    const stored = await repository.getBindingForInstance(holder.instanceId);
    await repository.upsertBinding({
      controllerInstanceId: holder.instanceId,
      logicalSerial: holder.instanceId,
      adbSerial: stored!.adbSerial,
      controllerSeenAt: new Date(),
      adbSeenAt: null,
      status: "detached",
    });
    expect(
      (await repository.getBindingForInstance(holder.instanceId))
        ?.remoteAdbPort,
    ).toBeNull();
    await expect(
      repository.allocateRemoteAdbPort(waiting.id, range),
    ).resolves.toBe(64_010);
  });

  it("moves a port that is outside a changed range", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const moved = await binding(repository);
    await expect(
      repository.allocateRemoteAdbPort(moved.id, { min: 64_020, max: 64_020 }),
    ).resolves.toBe(64_020);
    await expect(
      repository.allocateRemoteAdbPort(moved.id, { min: 64_030, max: 64_031 }),
    ).resolves.toBe(64_030);
  });

  it("gives two concurrent requests for the last port one winner", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const [first, second] = [
      await binding(repository),
      await binding(repository),
    ];
    const range = { min: 64_040, max: 64_040 };
    const results = await Promise.all([
      repository.allocateRemoteAdbPort(first.id, range),
      repository.allocateRemoteAdbPort(second.id, range),
    ]);
    expect(results.filter((port) => port === 64_040)).toHaveLength(1);
    expect(results.filter((port) => port === null)).toHaveLength(1);
  });

  it("rejects a port outside 1024–65535 in the column itself", async () => {
    if (!auth) throw new Error("DATABASE_URL is required");
    const repository = new Phase3Repository(auth.client);
    const row = await binding(repository);
    await expect(
      auth.client`UPDATE device_bindings SET remote_adb_port = 80 WHERE id = ${row.id}`,
    ).rejects.toMatchObject({ code: "23514" });
  });
});
