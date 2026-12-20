import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, verify } from "node:crypto";

import {
  PERMISSIONS,
  UNLICENSED_EFFECTIVE_FEATURES,
  UNLICENSED_LIMITS,
  canonicalJson,
  type LicensePayload,
} from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import type { AuthUser } from "../auth/model.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import { AuthService } from "../auth/service.js";
import { isoTimestamp } from "../automation/timestamps.js";
import { PostgresAuthRepository } from "../db/postgres-auth-repository.js";
import { signLicenseFile } from "./license-file.js";
import { generateLicenseTestKeys } from "./license-test-keys.js";
import {
  LicenseService,
  MemoryLicenseStore,
  licenseState,
} from "./license-service.js";

const DEPLOYMENT = "11111111-1111-4111-8111-111111111111";
const DAY_MS = 86_400_000;
const expiresAt = "2026-06-01T00:00:00.000Z";
const expiry = Date.parse(expiresAt);

const evidence = {
  requestId: "req-license",
  correlationId: "cor-license",
  ipHash: null,
  userAgentSummary: null,
};

function payload(overrides: Partial<LicensePayload> = {}): LicensePayload {
  return {
    schema: 1,
    licenseId: "22222222-2222-4222-8222-222222222222",
    deploymentId: DEPLOYMENT,
    customer: "Acme",
    edition: "standard",
    features: ["mobile"],
    maxInstances: 10,
    maxMobileDevices: 4,
    issuedAt: "2026-01-01T00:00:00.000Z",
    expiresAt,
    supportUntil: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("licenseState", () => {
  const base = {
    imported: true,
    signatureValid: true,
    deploymentMatches: true,
    expiresAt,
  };

  it("covers every row of the state table", () => {
    expect(
      licenseState({
        imported: false,
        signatureValid: false,
        deploymentMatches: false,
        expiresAt: null,
        now: new Date(expiry),
      }),
    ).toBe("unlicensed");
    expect(
      licenseState({ ...base, signatureValid: false, now: new Date(expiry) }),
    ).toBe("invalid");
    expect(
      licenseState({
        ...base,
        deploymentMatches: false,
        now: new Date(expiry),
      }),
    ).toBe("invalid");
    expect(
      licenseState({ ...base, expiresAt: null, now: new Date(expiry) }),
    ).toBe("valid");
    expect(
      licenseState({
        ...base,
        now: new Date(expiry - 30 * DAY_MS - 1),
      }),
    ).toBe("valid");
    expect(
      licenseState({ ...base, now: new Date(expiry - 30 * DAY_MS) }),
    ).toBe("expiring");
    expect(licenseState({ ...base, now: new Date(expiry - 1) })).toBe(
      "expiring",
    );
    expect(licenseState({ ...base, now: new Date(expiry) })).toBe("grace");
    expect(
      licenseState({ ...base, now: new Date(expiry + 7 * DAY_MS - 1) }),
    ).toBe("grace");
    expect(
      licenseState({ ...base, now: new Date(expiry + 7 * DAY_MS) }),
    ).toBe("expired");
  });
});

describe("license import", () => {
  const keys = generateLicenseTestKeys();

  function service(now = new Date("2026-01-15T00:00:00.000Z")) {
    const store = new MemoryLicenseStore(DEPLOYMENT);
    return {
      store,
      service: new LicenseService(store, {
        publicKey: keys.publicKey,
        now: () => now,
      }),
    };
  }

  it("rejects a payload whose canonical bytes were changed", async () => {
    const { service: licenses } = service();
    const file = signLicenseFile(payload(), keys.privateKey);
    const message = Buffer.from(canonicalJson(file.payload), "utf8");
    message[0] = message[0]! ^ 0xff;
    expect(
      verify(
        null,
        message,
        keys.publicKey,
        Buffer.from(file.signature, "base64"),
      ),
    ).toBe(false);
    const tampered = {
      ...file,
      payload: { ...file.payload, customer: `${file.payload.customer}x` },
    };
    await expect(
      licenses.importLicense(
        tampered,
        { userId: randomUUID(), label: "admin" },
        evidence,
      ),
    ).rejects.toMatchObject({ code: "LICENSE_SIGNATURE_INVALID", status: 400 });
  });

  it("rejects a license for another deployment", async () => {
    const { service: licenses } = service();
    const file = signLicenseFile(
      payload({ deploymentId: "33333333-3333-4333-8333-333333333333" }),
      keys.privateKey,
    );
    await expect(
      licenses.importLicense(
        file,
        { userId: randomUUID(), label: "admin" },
        evidence,
      ),
    ).rejects.toMatchObject({
      code: "LICENSE_DEPLOYMENT_MISMATCH",
      status: 400,
    });
  });

  it("rejects a license whose grace window has already ended", async () => {
    const { service: licenses } = service(new Date(expiry + 7 * DAY_MS));
    const file = signLicenseFile(payload(), keys.privateKey);
    await expect(
      licenses.importLicense(
        file,
        { userId: randomUUID(), label: "admin" },
        evidence,
      ),
    ).rejects.toMatchObject({ code: "LICENSE_EXPIRED", status: 400 });
  });

  it("deactivates the previous row when a new license is imported", async () => {
    const { store, service: licenses } = service();
    const first = signLicenseFile(payload(), keys.privateKey);
    const second = signLicenseFile(
      payload({
        licenseId: "44444444-4444-4444-8444-444444444444",
        edition: "professional",
        customer: "Beta",
        features: ["mobile", "branding"],
        maxInstances: 20,
      }),
      keys.privateKey,
    );
    await licenses.importLicense(
      first,
      { userId: randomUUID(), label: "admin" },
      evidence,
    );
    const status = await licenses.importLicense(
      second,
      { userId: randomUUID(), label: "admin" },
      { ...evidence, correlationId: "cor-license-2" },
    );
    expect(store.rows).toHaveLength(2);
    expect(store.rows.filter((row) => row.active).map((row) => row.licenseId)).toEqual([
      "44444444-4444-4444-8444-444444444444",
    ]);
    expect(status.state).toBe("valid");
    expect(status.license?.edition).toBe("professional");
    expect(status.effectiveLimits).toEqual({
      maxInstances: 20,
      maxMobileDevices: 4,
    });
    expect(status.effectiveFeatures).toEqual(["mobile", "branding"]);
    expect(store.audits[1]?.metadata).toEqual({
      licenseId: "44444444-4444-4444-8444-444444444444",
      edition: "professional",
      customer: "Beta",
    });
    expect(JSON.stringify(store.audits)).not.toContain(second.signature);
  });

  it("reports unlicensed limits and the evaluation feature set before import", async () => {
    const { service: licenses } = service();
    const status = await licenses.status();
    expect(status).toMatchObject({
      state: "unlicensed",
      deploymentId: DEPLOYMENT,
      license: null,
      usage: { instances: 0, mobileDevices: 0 },
      effectiveLimits: UNLICENSED_LIMITS,
      effectiveFeatures: [...UNLICENSED_EFFECTIVE_FEATURES],
    });
  });

  it("treats a stored file that fails verification as invalid", async () => {
    const { store, service: licenses } = service();
    store.rows.push({
      licenseId: payload().licenseId,
      payload: payload(),
      signature: "a".repeat(88),
      importedAt: new Date(),
      active: true,
    });
    await licenses.refresh();
    const status = await licenses.status();
    expect(status.state).toBe("invalid");
    expect(status.license).toBeNull();
    expect(status.effectiveLimits).toEqual(UNLICENSED_LIMITS);
  });
});

describe("license scripts and HTTP import", () => {
  it("accepts a file produced by sign-license.mjs", async () => {
    const keys = generateLicenseTestKeys();
    const directory = mkdtempSync(join(tmpdir(), "rclicense-"));
    try {
      const pem = keys.privateKey.export({ type: "pkcs8", format: "pem" });
      const keyPath = join(directory, "key.pem");
      const payloadPath = join(directory, "payload.json");
      const filePath = join(directory, "license.json");
      writeFileSync(keyPath, pem);
      writeFileSync(payloadPath, JSON.stringify(payload()));
      const root = new URL("../../../../", import.meta.url);
      const signed = execFileSync(
        process.execPath,
        [
          new URL("scripts/license/sign-license.mjs", root).pathname,
          "--key",
          keyPath,
          "--payload",
          payloadPath,
        ],
        { encoding: "utf8" },
      );
      writeFileSync(filePath, signed);
      const verified = execFileSync(
        process.execPath,
        [
          new URL("scripts/license/verify-license.mjs", root).pathname,
          "--key",
          keyPath,
          "--file",
          filePath,
        ],
        { encoding: "utf8" },
      );
      expect(verified).toBe("valid\n");
      const file = JSON.parse(signed) as unknown;
      const store = new MemoryLicenseStore(DEPLOYMENT);
      const licenses = new LicenseService(store, {
        publicKey: keys.publicKey,
        now: () => new Date("2026-01-15T00:00:00.000Z"),
      });
      const status = await licenses.importLicense(
        file,
        { userId: randomUUID(), label: "admin" },
        evidence,
      );
      expect(status.state).toBe("valid");

      const admin = await adminUser();
      const repository = new MemoryAuthRepository([admin], []);
      const app = createPlatformApp({
        authService: new AuthService(repository, {
          idleTtlMs: 30 * 60_000,
          absoluteTtlMs: 8 * 60 * 60_000,
          loginRateLimitWindowMs: 15 * 60_000,
          loginRateLimitMaxAttempts: 5,
          loginRateLimitBlockMs: 15 * 60_000,
        }),
        operations: repository,
        licenseService: licenses,
        allowedOrigins: ["https://platform.test"],
        allowedHosts: ["platform.test"],
      });
      const login = await app.request("https://platform.test/api/v1/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
        },
        body: JSON.stringify({
          account: admin.username,
          password: "correct horse battery staple",
        }),
      });
      expect(login.status).toBe(200);
      const loginBody = (await login.json()) as {
        data: { csrfToken: string };
      };
      const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
      const imported = await app.request("https://platform.test/api/v1/license", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: cookie,
          "x-csrf-token": loginBody.data.csrfToken,
        },
        body: signed,
      });
      expect(imported.status, await imported.clone().text()).toBe(200);
      const body = (await imported.json()) as {
        data: { state: string; license: { licenseId: string } | null };
      };
      expect(body.data.state).toBe("valid");
      expect(body.data.license?.licenseId).toBe(payload().licenseId);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

async function adminUser(): Promise<AuthUser> {
  return {
    id: randomUUID(),
    username: "license-admin",
    email: "license-admin@example.invalid",
    nickname: "授权管理员",
    passwordHash: await hashPassword("correct horse battery staple"),
    status: "active",
    authzVersion: 1,
    passwordChangeRequired: false,
    roles: ["super_admin"],
    permissions: [
      PERMISSIONS.SYSTEM_LICENSE_VIEW,
      PERMISSIONS.SYSTEM_LICENSE_MANAGE,
    ],
  };
}

const databaseUrl = process.env.DATABASE_URL;
const postgresSuite = databaseUrl ? describe : describe.skip;

postgresSuite("license import on PostgreSQL", () => {
  it("deactivates the previous active row and stores a readable imported_at", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const repository = PostgresAuthRepository.connect(databaseUrl);
    const keys = generateLicenseTestKeys();
    const licenses = LicenseService.connect(repository.client, {
      publicKey: keys.publicKey,
      now: () => new Date("2026-01-15T00:00:00.000Z"),
    });
    const firstId = randomUUID();
    const secondId = randomUUID();
    const firstCorrelation = `cor-${firstId}`;
    const secondCorrelation = `cor-${secondId}`;
    const username = `license-${firstId}`;
    const locked = await repository.client.reserve();
    await locked`SELECT pg_advisory_lock(hashtext('redroid-cloud:license-active'))`;
    const previous = await repository.client<{ id: string }[]>`
      SELECT id FROM platform_licenses WHERE active = true
    `;
    const [user] = await repository.client<{ id: string; username: string }[]>`
      INSERT INTO users (username, email, password_hash)
      VALUES (${username}, ${`${username}@example.invalid`}, 'not-a-login')
      RETURNING id, username
    `;
    if (!user) throw new Error("license integration test needs a user");
    try {
      const actor = { userId: user.id, label: user.username };
      await licenses.importLicense(
        signLicenseFile(
          payload({ licenseId: firstId, deploymentId: await deploymentOf(licenses) }),
          keys.privateKey,
        ),
        actor,
        { ...evidence, correlationId: firstCorrelation },
      );
      await licenses.importLicense(
        signLicenseFile(
          payload({
            licenseId: secondId,
            deploymentId: await deploymentOf(licenses),
            edition: "enterprise",
          }),
          keys.privateKey,
        ),
        actor,
        { ...evidence, correlationId: secondCorrelation },
      );
      const rows = await repository.client<
        { license_id: string; active: boolean; imported_at: Date | string }[]
      >`
        SELECT license_id, active, imported_at
        FROM platform_licenses
        WHERE license_id = ${firstId} OR license_id = ${secondId}
      `;
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(isoTimestamp(row.imported_at)).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        );
      }
      expect(rows.filter((row) => row.active).map((row) => row.license_id)).toEqual([
        secondId,
      ]);
      const [audit] = await repository.client<{ metadata_json: Record<string, unknown> }[]>`
        SELECT metadata_json FROM platform_audit_events
        WHERE correlation_id = ${secondCorrelation}
      `;
      expect(audit?.metadata_json).toMatchObject({
        licenseId: secondId,
        edition: "enterprise",
        customer: "Acme",
      });
      expect(audit?.metadata_json).not.toHaveProperty("signature");
    } finally {
      await repository.client`
        DELETE FROM audit_outbox
        WHERE payload_json->>'correlationId' IN (${firstCorrelation}, ${secondCorrelation})
      `;
      await repository.client`
        DELETE FROM platform_audit_events
        WHERE correlation_id IN (${firstCorrelation}, ${secondCorrelation})
      `;
      await repository.client`
        DELETE FROM platform_licenses
        WHERE license_id = ${firstId} OR license_id = ${secondId}
      `;
      if (previous[0]) {
        await repository.client`UPDATE platform_licenses SET active = false WHERE active = true`;
        await repository.client`
          UPDATE platform_licenses SET active = true WHERE id = ${previous[0].id}
        `;
      }
      await repository.client`DELETE FROM users WHERE id = ${user.id}`;
      await locked`SELECT pg_advisory_unlock(hashtext('redroid-cloud:license-active'))`;
      locked.release();
      await repository.client.end();
    }
  });
});

async function deploymentOf(licenses: LicenseService): Promise<string> {
  return (await licenses.status()).deploymentId;
}
