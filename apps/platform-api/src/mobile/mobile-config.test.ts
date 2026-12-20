import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  DEFAULT_MOBILE_BRANDING,
  MOBILE_API_VERSION,
  PERMISSIONS,
  mobileConfigSchema,
  type LicenseFeature,
  type LicensePayload,
  type MobileSettingsUpdate,
} from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import type { AuthUser } from "../auth/model.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import { AuthService } from "../auth/service.js";
import { signLicenseFile } from "../license/license-file.js";
import { generateLicenseTestKeys } from "../license/license-test-keys.js";
import { LicenseService, MemoryLicenseStore } from "../license/license-service.js";
import {
  MemoryMobileSettingsStore,
  MobileConfigService,
  MOBILE_PLATFORM_VERSION,
} from "./mobile-config.js";
import { MobileTrustService } from "./mobile-trust.js";

const DEPLOYMENT = "11111111-1111-4111-8111-111111111111";
const keys = generateLicenseTestKeys();

function payload(features: LicenseFeature[]): LicensePayload {
  return {
    schema: 1,
    licenseId: "22222222-2222-4222-8222-222222222222",
    deploymentId: DEPLOYMENT,
    customer: "Acme",
    edition: "professional",
    features,
    maxInstances: 5,
    maxMobileDevices: 3,
    issuedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-06-01T00:00:00.000Z",
    supportUntil: "2027-01-01T00:00:00.000Z",
  };
}

async function licensed(features: LicenseFeature[]): Promise<LicenseService> {
  const store = new MemoryLicenseStore(DEPLOYMENT);
  const service = new LicenseService(store, {
    publicKey: keys.publicKey,
    now: () => new Date("2026-01-15T00:00:00.000Z"),
  });
  await service.importLicense(
    signLicenseFile(payload(features), keys.privateKey),
    { userId: randomUUID(), label: "admin" },
    {
      requestId: "req-mobile",
      correlationId: "cor-mobile",
      ipHash: null,
      userAgentSummary: null,
    },
  );
  return service;
}

function png(width: number, height: number, extra = 0): Buffer {
  const bytes = Buffer.alloc(33 + extra);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

const release = {
  version: "2.0.0",
  buildNumber: 200,
  fileName: "redroid-cloud-2.0.0-200.apk",
  sha256: "ab".repeat(32),
  sizeBytes: 4,
  notes: "first",
  publishedAt: "2026-11-20T08:00:00Z",
};

function settings(logo: string | null = null): MobileSettingsUpdate {
  return {
    branding: {
      productName: "Acme Cloud",
      primaryColor: "#112233",
      logoPngBase64: logo,
      privacyPolicyUrl: "https://example.invalid/privacy",
      termsUrl: null,
      supportContact: "ops@example.invalid",
    },
    policy: {
      requireBiometric: true,
      idleLockMinutes: 15,
      watermark: true,
      blockScreenCapture: true,
    },
    minAppBuild: 20,
  };
}

async function harness(features: LicenseFeature[]) {
  const dir = await mkdtemp(path.join(tmpdir(), "mobile-releases-"));
  const warnings: string[] = [];
  const store = new MemoryMobileSettingsStore();
  const config = new MobileConfigService({
    store,
    license: await licensed(features),
    releasesDir: dir,
    diagnosticsDir: "/var/lib/redroid-cloud/mobile-diagnostics",
    warn: (message) => warnings.push(message),
  });
  const admin: AuthUser = {
    id: randomUUID(),
    username: "mobile-admin",
    email: "mobile-admin@example.invalid",
    nickname: "移动端管理员",
    passwordHash: await hashPassword("correct horse battery staple"),
    status: "active",
    authzVersion: 1,
    passwordChangeRequired: false,
    roles: ["super_admin"],
    permissions: [PERMISSIONS.SYSTEM_MOBILE_MANAGE],
  };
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
    mobileConfig: config,
    mobileTrust: new MobileTrustService({
      anchorPath: null,
      serverCertPath: null,
    }),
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
  const body = (await login.json()) as { data: { csrfToken: string } };
  const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
  return {
    app,
    dir,
    warnings,
    store,
    cookie,
    csrf: body.data.csrfToken,
  };
}

describe("mobile config", () => {
  it("returns no android release when the manifest is missing, corrupt, or the file size differs", async () => {
    const missing = await harness(["mobile"]);
    const missingConfig = mobileConfigSchema.parse(
      ((await (
        await missing.app.request("https://platform.test/api/v1/mobile/config")
      ).json()) as { data: unknown }).data,
    );
    expect(missingConfig.releases.android).toBeNull();
    expect(missingConfig.apiVersion).toBe(MOBILE_API_VERSION);
    // The App gates its clear-data ticket request on this list.
    expect(missingConfig.controlCapabilities).toContain("apps.clear-data");
    expect(missing.warnings.some((line) => line.includes("missing"))).toBe(true);

    const corrupt = await harness(["mobile"]);
    await writeFile(path.join(corrupt.dir, "manifest.json"), "{", "utf8");
    const corruptBody = await corrupt.app.request(
      "https://platform.test/api/v1/mobile/config",
    );
    expect(corruptBody.headers.get("cache-control")).toBe("no-store");
    expect(
      mobileConfigSchema.parse(
        ((await corruptBody.json()) as { data: unknown }).data,
      ).releases.android,
    ).toBeNull();

    const sized = await harness(["mobile"]);
    await writeFile(
      path.join(sized.dir, "manifest.json"),
      JSON.stringify({ schema: 1, android: release }),
      "utf8",
    );
    await writeFile(path.join(sized.dir, release.fileName), Buffer.from("no"));
    const sizedBody = mobileConfigSchema.parse(
      ((await (
        await sized.app.request("https://platform.test/api/v1/mobile/config")
      ).json()) as { data: unknown }).data,
    );
    expect(sizedBody.releases.android).toBeNull();
    expect(sized.warnings.some((line) => line.includes("size"))).toBe(true);

    await writeFile(
      path.join(sized.dir, release.fileName),
      Buffer.from("apk!"),
    );
    const published = mobileConfigSchema.parse(
      ((await (
        await sized.app.request("https://platform.test/api/v1/mobile/config")
      ).json()) as { data: unknown }).data,
    );
    expect(published.releases.android).toEqual({
      ...release,
      url: "/downloads/mobile/redroid-cloud-2.0.0-200.apk",
    });
  });

  it("hides custom branding without the feature and forces the security switches off", async () => {
    const session = await harness(["mobile"]);
    const saved = await session.app.request(
      "https://platform.test/api/v1/mobile/settings",
      {
        method: "PUT",
        headers: {
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "x-csrf-token": session.csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(settings(png(16, 16).toString("base64"))),
      },
    );
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(session.store.audits).toEqual([
      {
        action: "system.mobile.settings.update",
        metadata: { productName: "Acme Cloud", minAppBuild: 20 },
      },
    ]);
    const config = mobileConfigSchema.parse(
      ((await (
        await session.app.request("https://platform.test/api/v1/mobile/config")
      ).json()) as { data: unknown }).data,
    );
    expect(config.branding).toEqual(DEFAULT_MOBILE_BRANDING);
    expect(config.policy).toEqual({
      requireBiometric: false,
      idleLockMinutes: 15,
      watermark: false,
      blockScreenCapture: false,
    });
    expect(config.license).toMatchObject({
      state: "valid",
      edition: "professional",
      features: ["mobile"],
    });
    expect(config.license).not.toHaveProperty("customer");
    expect(config.pairing.enabled).toBe(true);
    expect(config.platformVersion).toBe(MOBILE_PLATFORM_VERSION);
    expect(config.minAppBuild).toBe(20);

    const stored = await session.app.request(
      "https://platform.test/api/v1/mobile/settings",
      { headers: { Host: "platform.test", Cookie: session.cookie } },
    );
    expect(stored.status).toBe(200);
    expect(
      ((await stored.json()) as { data: MobileSettingsUpdate }).data.branding
        .productName,
    ).toBe("Acme Cloud");
  });

  it("publishes branding and security switches when the license includes them", async () => {
    const session = await harness(["mobile", "branding", "security"]);
    const saved = await session.app.request(
      "https://platform.test/api/v1/mobile/settings",
      {
        method: "PUT",
        headers: {
          Host: "platform.test",
          Origin: "https://platform.test",
          Cookie: session.cookie,
          "x-csrf-token": session.csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(settings()),
      },
    );
    expect(saved.status).toBe(200);
    const config = mobileConfigSchema.parse(
      ((await (
        await session.app.request("https://platform.test/api/v1/mobile/config")
      ).json()) as { data: unknown }).data,
    );
    expect(config.branding.productName).toBe("Acme Cloud");
    expect(config.policy.requireBiometric).toBe(true);
    expect(config.policy.watermark).toBe(true);
    expect(config.policy.blockScreenCapture).toBe(true);
  });

  it("rejects a logo that is not a PNG or is larger than 64 KB", async () => {
    const session = await harness(["branding"]);
    const headers = {
      Host: "platform.test",
      Origin: "https://platform.test",
      Cookie: session.cookie,
      "x-csrf-token": session.csrf,
      "Content-Type": "application/json",
    };
    const text = await session.app.request(
      "https://platform.test/api/v1/mobile/settings",
      {
        method: "PUT",
        headers,
        body: JSON.stringify(settings(Buffer.from("not a png").toString("base64"))),
      },
    );
    expect(text.status).toBe(400);
    expect(((await text.json()) as { error: { code: string } }).error.code).toBe(
      "VALIDATION_FAILED",
    );
    const huge = await session.app.request(
      "https://platform.test/api/v1/mobile/settings",
      {
        method: "PUT",
        headers,
        body: JSON.stringify(
          settings(png(16, 16, 64 * 1024).toString("base64")),
        ),
      },
    );
    expect(huge.status).toBe(400);
    expect(((await huge.json()) as { error: { code: string } }).error.code).toBe(
      "VALIDATION_FAILED",
    );
    const wide = await session.app.request(
      "https://platform.test/api/v1/mobile/settings",
      {
        method: "PUT",
        headers,
        body: JSON.stringify(settings(png(513, 16).toString("base64"))),
      },
    );
    expect(wide.status).toBe(400);
  });
});
