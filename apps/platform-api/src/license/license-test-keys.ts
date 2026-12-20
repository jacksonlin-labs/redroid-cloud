import { generateKeyPairSync, type KeyObject } from "node:crypto";

/** Runtime Ed25519 pair. The private key never leaves the process. */
export function generateLicenseTestKeys(): {
  publicKey: KeyObject;
  privateKey: KeyObject;
} {
  return generateKeyPairSync("ed25519");
}
