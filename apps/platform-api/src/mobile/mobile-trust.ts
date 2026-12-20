import { readFile } from "node:fs/promises";
import { X509Certificate } from "node:crypto";

import { mobileTrustSchema, type MobileTrust } from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";

export type MobileTrustPaths = {
  anchorPath: string | null;
  serverCertPath: string | null;
};

export class MobileTrustService {
  constructor(private readonly paths: MobileTrustPaths) {}

  read(): Promise<MobileTrust> {
    return readMobileTrust(this.paths);
  }
}

export async function readMobileTrust(
  paths: MobileTrustPaths,
): Promise<MobileTrust> {
  const serverPem = await readCertificate(paths.serverCertPath);
  const anchorConfigured = paths.anchorPath !== null;
  const anchorPem = anchorConfigured
    ? await readCertificate(paths.anchorPath)
    : null;
  return mobileTrustSchema.parse({
    anchorPem,
    anchorSha256: anchorPem === null ? null : fingerprint(anchorPem),
    serverSha256: fingerprint(serverPem),
  });
}

async function readCertificate(filePath: string | null): Promise<string> {
  if (!filePath) unavailable();
  try {
    const pem = await readFile(filePath, "utf8");
    fingerprint(pem);
    return pem;
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    unavailable();
  }
}

function fingerprint(pem: string): string {
  try {
    return new X509Certificate(pem).fingerprint256
      .replaceAll(":", "")
      .toLowerCase();
  } catch {
    unavailable();
  }
}

function unavailable(): never {
  throw new PlatformError(
    "MOBILE_TRUST_UNAVAILABLE",
    "平台未配置证书信息，请联系管理员",
    503,
  );
}
