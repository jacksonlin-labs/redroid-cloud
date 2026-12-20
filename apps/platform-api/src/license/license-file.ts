import { sign, verify, type KeyObject } from "node:crypto";

import {
  canonicalJson,
  LICENSE_GRACE_DAYS,
  type LicenseFile,
  type LicensePayload,
} from "@redroid/shared";

const DAY_MS = 86_400_000;
const ED25519_SIGNATURE_BYTES = 64;

export function signLicenseFile(
  payload: LicensePayload,
  privateKey: KeyObject,
): LicenseFile {
  const signature = sign(
    null,
    Buffer.from(canonicalJson(payload), "utf8"),
    privateKey,
  ).toString("base64");
  return { payload, signature };
}

export function verifyLicenseSignature(
  payload: LicensePayload,
  signatureB64: string,
  publicKey: KeyObject,
): boolean {
  const signature = Buffer.from(signatureB64, "base64");
  if (signature.length !== ED25519_SIGNATURE_BYTES) return false;
  const message = Buffer.from(canonicalJson(payload), "utf8");
  return verify(null, message, publicKey, signature);
}

/** True once the grace window has ended. A null expiry never ends. */
export function licensePastGrace(
  expiresAt: string | null,
  now: Date,
): boolean {
  if (expiresAt === null) return false;
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry)) return true;
  return now.getTime() >= expiry + LICENSE_GRACE_DAYS * DAY_MS;
}
