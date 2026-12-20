import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  MOBILE_SCOPES,
  mobileLoginResponseSchema,
  mobilePairingCreateResponseSchema,
  mobilePairingStatusSchema,
  type LicenseFeature,
  type LicensePayload,
} from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import type { AuthUser } from "../auth/model.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import { AuthService } from "../auth/service.js";
import { signLicenseFile } from "../license/license-file.js";
import { generateLicenseTestKeys } from "../license/license-test-keys.js";
import {
  LicenseService,
  MemoryLicenseStore,
} from "../license/license-service.js";
import {
  MemoryMobileSettingsStore,
  MobileConfigService,
} from "./mobile-config.js";
import {
  MemoryPairingStore,
  MobilePairingService,
} from "./mobile-pairing.js";
import { MobileTrustService } from "./mobile-trust.js";

const DEPLOYMENT = "11111111-1111-4111-8111-111111111111";
const keys = generateLicenseTestKeys();
const password = "correct horse battery staple";

const certificate = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), "pair-cert-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ed25519",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=pair-test",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const pem = readFileSync(certPath, "utf8");
  rmSync(keyPath, { force: true });
  return { pem, certPath, dir };
})();

function payload(features: LicenseFeature[], maxMobileDevices = 3): LicensePayload {
  return {
    schema: 1,
    licenseId: "22222222-2222-4222-8222-222222222222",
    deploymentId: DEPLOYMENT,
    customer: "Acme",
    edition: "professional",
    features,
    maxInstances: 5,
    maxMobileDevices,
    issuedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-06-01T00:00:00.000Z",
    supportUntil: "2027-01-01T00:00:00.000Z",
  };
}

async function licensed(
  features: LicenseFeature[],
  maxMobileDevices = 3,
  mobileDevices = 0,
) {
  const store = new MemoryLicenseStore(DEPLOYMENT);
  store.mobileDevices = mobileDevices;
  const service = new LicenseService(store, {
    publicKey: keys.publicKey,
    now: () => new Date("2026-01-15T00:00:00.000Z"),
  });
  await service.importLicense(
    signLicenseFile(payload(features, maxMobileDevices), keys.privateKey),
    { userId: randomUUID(), label: "admin" },
    {
      requestId: "req-pair",
      correlationId: "cor-pair",
      ipHash: null,
      userAgentSummary: null,
    },
  );
  return { service, store };
}

async function harness(options?: {
  features?: LicenseFeature[];
  maxMobileDevices?: number;
  mobileDevices?: number;
  now?: Date;
}) {
  const now = { current: options?.now ?? new Date("2026-03-01T00:00:00.000Z") };
  const license = await licensed(
    options?.features ?? ["mobile"],
    options?.maxMobileDevices ?? 3,
    options?.mobileDevices ?? 0,
  );
  const passwordHash = await hashPassword(password);
  const admin: AuthUser = {
    id: randomUUID(),
    username: "pair-user",
    email: "pair-user@example.invalid",
    nickname: "配对用户",
    passwordHash,
    status: "active",
    authzVersion: 1,
    passwordChangeRequired: false,
    roles: ["developer"],
    permissions: [...MOBILE_SCOPES],
  };
  const repository = new MemoryAuthRepository([admin], []);
  const auth = new AuthService(repository, {
    idleTtlMs: 30 * 60_000,
    absoluteTtlMs: 8 * 60 * 60_000,
    loginRateLimitWindowMs: 15 * 60_000,
    loginRateLimitMaxAttempts: 5,
    loginRateLimitBlockMs: 15 * 60_000,
  });
  const released: string[][] = [];
  const pairing = new MobilePairingService({
    store: new MemoryPairingStore(),
    auth,
    license: license.service,
    config: new MobileConfigService({
      store: new MemoryMobileSettingsStore(),
      license: license.service,
      releasesDir: path.join(tmpdir(), "missing-releases"),
      diagnosticsDir: "/var/lib/redroid-cloud/mobile-diagnostics",
      warn: () => undefined,
    }),
    trust: new MobileTrustService({
      anchorPath: null,
      serverCertPath: certificate.certPath,
    }),
    now: () => now.current,
    releaseControlSessions: (ids) => {
      released.push([...ids]);
      return Promise.resolve();
    },
  });
  const app = createPlatformApp({
    authService: auth,
    operations: repository,
    licenseService: license.service,
    mobilePairing: pairing,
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
    body: JSON.stringify({ account: admin.username, password }),
  });
  expect(login.status, await login.clone().text()).toBe(200);
  const loginBody = (await login.json()) as { data: { csrfToken: string } };
  const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
  return {
    app,
    repository,
    license: license.store,
    now,
    released,
    pairing,
    cookie,
    csrf: loginBody.data.csrfToken,
  };
}

function browser(cookie: string, csrf: string): Record<string, string> {
  return {
    Host: "platform.test",
    Origin: "https://platform.test",
    Cookie: cookie,
    "x-csrf-token": csrf,
    "Content-Type": "application/json",
  };
}

async function createPairing(session: Awaited<ReturnType<typeof harness>>) {
  const response = await session.app.request(
    "https://platform.test/api/v1/mobile/pairings",
    { method: "POST", headers: browser(session.cookie, session.csrf) },
  );
  expect(response.status, await response.clone().text()).toBe(201);
  const body = mobilePairingCreateResponseSchema.parse(
    ((await response.json()) as { data: unknown }).data,
  );
  const code = new URLSearchParams(body.qrUri.slice("rcloud://pair?".length)).get(
    "c",
  );
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(JSON.stringify(session.repository.audits)).not.toContain(code);
  return { ...body, code: code ?? "" };
}

describe("mobile pairing", () => {
  it("redeems a code once, even when two requests race", async () => {
    const session = await harness();
    const created = await createPairing(session);
    const pair = () =>
      session.app.request("https://platform.test/api/v1/auth/mobile/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          code: created.code,
          deviceName: "Pixel",
          platform: "android",
        }),
      });
    const [first, second] = await Promise.all([pair(), pair()]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 400]);
    const ok = first.status === 200 ? first : second;
    const denied = first.status === 400 ? first : second;
    expect(
      ((await denied.json()) as { error: { code: string } }).error.code,
    ).toBe("MOBILE_PAIRING_INVALID");
    const body = mobileLoginResponseSchema.parse(await ok.json());
    expect(body.session.token.length).toBeGreaterThan(20);
    const status = await session.app.request(
      `https://platform.test/api/v1/mobile/pairings/${created.pairingId}`,
      { headers: { Host: "platform.test", Cookie: session.cookie } },
    );
    expect(mobilePairingStatusSchema.parse(
      ((await status.json()) as { data: unknown }).data,
    )).toMatchObject({ status: "consumed", deviceName: "Pixel" });
    const again = await pair();
    expect(again.status).toBe(400);
    expect(
      ((await again.json()) as { error: { code: string } }).error.code,
    ).toBe("MOBILE_PAIRING_INVALID");
  });

  it("rejects an expired code with the same error as an unknown code", async () => {
    const session = await harness();
    const created = await createPairing(session);
    session.now.current = new Date(
      session.now.current.getTime() + 6 * 60 * 1000,
    );
    const expired = await session.app.request(
      "https://platform.test/api/v1/auth/mobile/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          code: created.code,
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    const unknown = await session.app.request(
      "https://platform.test/api/v1/auth/mobile/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          code: "a".repeat(43),
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    expect(expired.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(
      ((await expired.json()) as { error: { code: string } }).error.code,
    ).toBe("MOBILE_PAIRING_INVALID");
    expect(
      ((await unknown.json()) as { error: { code: string } }).error.code,
    ).toBe("MOBILE_PAIRING_INVALID");
  });

  it("holds the code when the device ceiling is reached, then allows it under the ceiling", async () => {
    const session = await harness({ maxMobileDevices: 1, mobileDevices: 1 });
    const created = await createPairing(session);
    const blocked = await session.app.request(
      "https://platform.test/api/v1/auth/mobile/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          code: created.code,
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    expect(blocked.status).toBe(409);
    expect(
      ((await blocked.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_MOBILE_DEVICE_LIMIT");
    session.license.mobileDevices = 0;
    const allowed = await session.app.request(
      "https://platform.test/api/v1/auth/mobile/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          code: created.code,
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    expect(allowed.status, await allowed.clone().text()).toBe(200);
  });

  it("refuses pairing codes when the license has no mobile feature", async () => {
    const session = await harness({ features: ["automation"] });
    const response = await session.app.request(
      "https://platform.test/api/v1/mobile/pairings",
      { method: "POST", headers: browser(session.cookie, session.csrf) },
    );
    expect(response.status).toBe(403);
    expect(
      ((await response.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_FEATURE_DISABLED");
  });

  it("revokes the device token and asks for its control sessions to be released", async () => {
    const session = await harness();
    const created = await createPairing(session);
    const paired = await session.app.request(
      "https://platform.test/api/v1/auth/mobile/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          code: created.code,
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    const body = mobileLoginResponseSchema.parse(await paired.json());
    const listed = await session.app.request(
      "https://platform.test/api/v1/auth/mobile/devices",
      {
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${body.session.token}`,
        },
      },
    );
    expect(listed.status, await listed.clone().text()).toBe(200);
    const devices = (
      (await listed.json()) as {
        data: { devices: { tokenId: string; current: boolean; deviceName: string }[] };
      }
    ).data.devices;
    expect(devices).toEqual([
      expect.objectContaining({
        deviceName: "Pixel",
        current: true,
        tokenId: body.apiToken.id,
      }),
    ]);
    const revoked = await session.app.request(
      `https://platform.test/api/v1/auth/mobile/devices/${body.apiToken.id}`,
      {
        method: "DELETE",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${body.session.token}`,
        },
      },
    );
    expect(revoked.status).toBe(204);
    expect(session.released.some((ids) => ids.length > 0)).toBe(true);
    const profile = await session.app.request(
      "https://platform.test/api/v1/profile",
      {
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${body.session.token}`,
        },
      },
    );
    expect(profile.status).toBe(401);
  });

  it("still requires CSRF on cookie change-password", async () => {
    const session = await harness();
    const missing = await session.app.request(
      "https://platform.test/api/v1/auth/change-password",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          currentPassword: password,
          newPassword: "replacement-passphrase",
        }),
      },
    );
    expect(missing.status).toBe(403);
    expect(
      ((await missing.json()) as { error: { code: string } }).error.code,
    ).toBe("CSRF_INVALID");
  });
});

const databaseUrl = process.env.DATABASE_URL;
const realDb = databaseUrl ? describe : describe.skip;

realDb("change-password CSRF on PostgreSQL", () => {
  it("rejects a cookie request that omits the CSRF token", async () => {
    const { PostgresAuthRepository } = await import(
      "../db/postgres-auth-repository.js"
    );
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const repository = PostgresAuthRepository.connect(databaseUrl);
    const username = `csrf-${randomUUID()}`;
    const passwordHash = await hashPassword("correct horse battery staple");
    const [user] = await repository.client<{ id: string }[]>`
      INSERT INTO users (username, email, password_hash, password_change_required)
      VALUES (${username}, ${`${username}@example.invalid`}, ${passwordHash}, false)
      RETURNING id
    `;
    if (!user) throw new Error("CSRF integration test needs a user");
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
            account: username,
            password: "correct horse battery staple",
          }),
        },
      );
      expect(login.status, await login.clone().text()).toBe(200);
      const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
      const missing = await app.request(
        "https://platform.test/api/v1/auth/change-password",
        {
          method: "POST",
          headers: {
            Host: "platform.test",
            Origin: "https://platform.test",
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            currentPassword: "correct horse battery staple",
            newPassword: "replacement-passphrase",
          }),
        },
      );
      expect(missing.status).toBe(403);
      expect(
        ((await missing.json()) as { error: { code: string } }).error.code,
      ).toBe("CSRF_INVALID");
    } finally {
      await repository.client`DELETE FROM web_sessions WHERE user_id = ${user.id}`;
      await repository.client`DELETE FROM users WHERE id = ${user.id}`;
      await repository.client.end();
    }
  });
});
