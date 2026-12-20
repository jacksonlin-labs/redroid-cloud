import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { mobileTrustSchema } from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import { AuthService } from "../auth/service.js";
import { MobileConfigService, MemoryMobileSettingsStore } from "./mobile-config.js";
import { MobileTrustService } from "./mobile-trust.js";

function certificate(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-trust-"));
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ed25519",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=mobile-trust-test",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const pem = readFileSync(cert, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return pem;
}

function appWith(trust: MobileTrustService) {
  const repository = new MemoryAuthRepository([], []);
  return createPlatformApp({
    authService: new AuthService(repository, {
      idleTtlMs: 30 * 60_000,
      absoluteTtlMs: 8 * 60 * 60_000,
      loginRateLimitWindowMs: 15 * 60_000,
      loginRateLimitMaxAttempts: 5,
      loginRateLimitBlockMs: 15 * 60_000,
    }),
    operations: repository,
    mobileConfig: new MobileConfigService({
      store: new MemoryMobileSettingsStore(),
      releasesDir: path.join(tmpdir(), "missing-mobile-releases"),
      diagnosticsDir: "/var/lib/redroid-cloud/mobile-diagnostics",
      warn: () => undefined,
    }),
    mobileTrust: trust,
    allowedOrigins: ["https://platform.test"],
    allowedHosts: ["platform.test"],
  });
}

describe("mobile trust", () => {
  it("returns 503 when a certificate file cannot be read", async () => {
    const app = appWith(
      new MobileTrustService({
        anchorPath: null,
        serverCertPath: path.join(tmpdir(), "missing-server.pem"),
      }),
    );
    const response = await app.request("https://platform.test/api/v1/mobile/trust");
    expect(response.status).toBe(503);
    expect(
      ((await response.json()) as { error: { code: string } }).error.code,
    ).toBe("MOBILE_TRUST_UNAVAILABLE");
  });

  it("returns the server fingerprint and a null anchor when the anchor is not configured", async () => {
    const pem = certificate();
    const dir = mkdtempSync(path.join(tmpdir(), "mobile-trust-cert-"));
    const serverCertPath = path.join(dir, "server.pem");
    writeFileSync(serverCertPath, pem);
    const app = appWith(
      new MobileTrustService({ anchorPath: null, serverCertPath }),
    );
    const response = await app.request("https://platform.test/api/v1/mobile/trust");
    expect(response.status, await response.clone().text()).toBe(200);
    const body = mobileTrustSchema.parse(
      ((await response.json()) as { data: unknown }).data,
    );
    expect(body.anchorPem).toBeNull();
    expect(body.anchorSha256).toBeNull();
    expect(body.serverSha256).toBe(
      new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase(),
    );
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns the anchor PEM even when it is the same file as the server certificate", async () => {
    const pem = certificate();
    const dir = mkdtempSync(path.join(tmpdir(), "mobile-trust-same-"));
    const serverCertPath = path.join(dir, "server.pem");
    writeFileSync(serverCertPath, pem);
    const app = appWith(
      new MobileTrustService({ anchorPath: serverCertPath, serverCertPath }),
    );
    const response = await app.request("https://platform.test/api/v1/mobile/trust");
    expect(response.status).toBe(200);
    const body = mobileTrustSchema.parse(
      ((await response.json()) as { data: unknown }).data,
    );
    expect(body.anchorPem).toBe(pem);
    expect(body.anchorSha256).toBe(body.serverSha256);
    rmSync(dir, { recursive: true, force: true });
  });
});
