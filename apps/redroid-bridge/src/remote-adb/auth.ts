/**
 * ADB RSA authentication (01 §5.11): the Android public-key format a client
 * sends in AUTH(RSAPUBLICKEY) and the signature it sends in AUTH(SIGNATURE).
 *
 * The key is base64 of 524 bytes: u32 len = 64, u32 n0inv, u32[64] n,
 * u32[64] rr, u32 exponent, all little-endian with the least significant word
 * first. adb only ever makes 2048-bit keys, and the platform accepts exactly
 * this layout with exponent 65537 (phase3 `addAdbKey`), so anything else is
 * refused here too. The fingerprint is the platform's `stfAdbFingerprint`:
 * MD5 of the 524 bytes as colon-separated lowercase hex.
 */

import {
  createHash,
  createPublicKey,
  constants as cryptoConstants,
  publicDecrypt,
  timingSafeEqual,
  type KeyObject,
} from "node:crypto";

import { TOKEN_BYTES } from "./constants.js";

const KEY_BYTES = 524;
/** The platform's `publicKey` limit (packages/shared phase3 schema). */
const KEY_TEXT_MAX = 16_384;
const MODULUS_WORDS = 64;
const MODULUS_BYTES = MODULUS_WORDS * 4;
const EXPONENT = 65_537;
/** DER DigestInfo prefix for SHA-1, as adbd's RSA_verify(NID_sha1) expects. */
const SHA1_DIGEST_INFO = Buffer.from("3021300906052b0e03021a05000414", "hex");

export interface AndroidPublicKey {
  readonly key: KeyObject;
  readonly fingerprint: string;
  readonly comment: string;
  /** `<base64>` or `<base64> <comment>`, as the platform stores it. */
  readonly raw: string;
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");

/**
 * Parses `"<base64(524 bytes)> <comment>"`; returns null when malformed or
 * longer than the platform accepts. The comment is client-chosen and ends up
 * in the confirmation dialog, so control and format characters (including
 * bidi overrides) are removed from it.
 */
export function parseAndroidPublicKey(text: string): AndroidPublicKey | null {
  // AUTH(RSAPUBLICKEY) data ends in a NUL.
  const trimmed = text.replace(/\0+$/, "").trim();
  if (trimmed.length > KEY_TEXT_MAX) return null;
  const space = trimmed.search(/\s/);
  const encoded = space < 0 ? trimmed : trimmed.slice(0, space);
  const comment =
    space < 0
      ? ""
      : trimmed
          .slice(space)
          .replace(/[\p{Cc}\p{Cf}]/gu, "")
          .trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const decoded = Buffer.from(encoded, "base64");
  if (
    decoded.length !== KEY_BYTES ||
    decoded.readUInt32LE(0) !== MODULUS_WORDS ||
    decoded.readUInt32LE(KEY_BYTES - 4) !== EXPONENT
  )
    return null;
  const modulus = Buffer.from(decoded.subarray(8, 8 + MODULUS_BYTES)).reverse();
  if (modulus.every((byte) => byte === 0)) return null;
  const exponent = Buffer.alloc(4);
  exponent.writeUInt32BE(EXPONENT);
  const key = createPublicKey({
    key: {
      kty: "RSA",
      n: base64url(modulus),
      e: base64url(exponent.subarray(exponent.findIndex((byte) => byte !== 0))),
    },
    format: "jwk",
  });
  return {
    key,
    fingerprint: createHash("md5")
      .update(decoded)
      .digest("hex")
      .match(/../g)!
      .join(":"),
    comment,
    raw: comment ? `${encoded} ${comment}` : encoded,
  };
}

/** Checks a PKCS#1 v1.5 signature over the 20-byte token's SHA-1 DigestInfo. */
export function verifyTokenSignature(
  key: AndroidPublicKey,
  token: Buffer,
  signature: Buffer,
): boolean {
  if (token.length !== TOKEN_BYTES || signature.length !== MODULUS_BYTES)
    return false;
  let recovered: Buffer;
  try {
    recovered = publicDecrypt(
      { key: key.key, padding: cryptoConstants.RSA_PKCS1_PADDING },
      signature,
    );
  } catch {
    // Bad padding means the signature was not made with this key: an
    // ordinary "no match", the caller tries the next key.
    return false;
  }
  const expected = Buffer.concat([SHA1_DIGEST_INFO, token]);
  return (
    recovered.length === expected.length && timingSafeEqual(recovered, expected)
  );
}
