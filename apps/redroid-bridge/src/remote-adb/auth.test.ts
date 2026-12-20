import {
  constants as cryptoConstants,
  generateKeyPairSync,
  privateEncrypt,
  type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseAndroidPublicKey, verifyTokenSignature } from "./auth.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/remote-adb/${name}`, import.meta.url));

const publicKeyText = fixture("test-adbkey.pub").toString("utf8");
const token = fixture("token.bin");
const signature = fixture("signature.bin");

/** Little-endian bytes of `value`, `bytes` long. */
const le = (value: bigint, bytes: number) => {
  const out = Buffer.alloc(bytes);
  for (let index = 0; index < bytes; index += 1) {
    out[index] = Number((value >> BigInt(index * 8)) & 0xffn);
  }
  return out;
};

const modPow = (base: bigint, exponent: bigint, modulus: bigint) => {
  let result = 1n;
  let b = base % modulus;
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
  }
  return result;
};

/** Constructed: adb's Android key layout for any RSA key, `words` u32 long. */
const androidKey = (publicKey: KeyObject, words: number, exponent = 65_537) => {
  const jwk = publicKey.export({ format: "jwk" });
  const n = BigInt(`0x${Buffer.from(jwk.n!, "base64url").toString("hex")}`);
  const word = 1n << 32n;
  // n0inv = -1 / n[0] mod 2^32.
  const n0inv = (word - modPow(n % word, word / 2n - 1n, word)) % word;
  const rr = (1n << BigInt(words * 64)) % n;
  const header = Buffer.alloc(8);
  header.writeUInt32LE(words, 0);
  header.writeUInt32LE(Number(n0inv), 4);
  const tail = Buffer.alloc(4);
  tail.writeUInt32LE(exponent, 0);
  return Buffer.concat([
    header,
    le(n, words * 4),
    le(rr, words * 4),
    tail,
  ]).toString("base64");
};

const sign = (privateKey: KeyObject, data: Buffer) =>
  privateEncrypt(
    { key: privateKey, padding: cryptoConstants.RSA_PKCS1_PADDING },
    Buffer.concat([Buffer.from("3021300906052b0e03021a05000414", "hex"), data]),
  );

describe("parseAndroidPublicKey", () => {
  it("reads the recorded adb keygen key", () => {
    const key = parseAndroidPublicKey(publicKeyText);
    expect(key).not.toBeNull();
    expect(key!.comment).toBe("sr-t24-test-only@fixture");
    expect(key!.key.asymmetricKeyDetails).toMatchObject({
      modulusLength: 2048,
      publicExponent: 65_537n,
    });
    expect(key!.raw).toBe(publicKeyText.trim());
  });

  it("gives the same fingerprint as the platform's stfAdbFingerprint", () => {
    // Output of apps/platform-api stfAdbFingerprint for test-adbkey.pub.
    expect(parseAndroidPublicKey(publicKeyText)!.fingerprint).toBe(
      "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf",
    );
  });

  it("accepts the AUTH(RSAPUBLICKEY) form: trailing NUL, no comment", () => {
    const [encoded] = publicKeyText.trim().split(/\s+/);
    const key = parseAndroidPublicKey(`${encoded}\0`);
    expect(key?.comment).toBe("");
    expect(key?.raw).toBe(encoded);
  });

  it("removes control and bidi characters from the comment", () => {
    const [encoded] = publicKeyText.trim().split(/\s+/);
    const key = parseAndroidPublicKey(`${encoded} ev\u202eil\u0007@host`);
    expect(key?.comment).toBe("evil@host");
    expect(key?.raw).toBe(`${encoded} evil@host`);
  });

  it("refuses key text longer than the platform accepts", () => {
    const [encoded] = publicKeyText.trim().split(/\s+/);
    expect(
      parseAndroidPublicKey(`${encoded} ${"a".repeat(16_384)}`),
    ).toBeNull();
  });

  it("reads a constructed 2048-bit key with the right modulus", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const key = parseAndroidPublicKey(`${androidKey(publicKey, 64)} c@t`);
    expect(key!.key.export({ format: "jwk" }).n).toBe(
      publicKey.export({ format: "jwk" }).n,
    );
  });

  it("refuses a constructed 4096-bit key (adb and the platform take only 2048)", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 4096 });
    expect(parseAndroidPublicKey(androidKey(publicKey, 128))).toBeNull();
  });

  it.each([
    ["empty", ""],
    ["not base64", "!!!! comment"],
    ["short", `${Buffer.alloc(100).toString("base64")} c`],
  ])("refuses %s input", (_name, text) => {
    expect(parseAndroidPublicKey(text)).toBeNull();
  });

  it("refuses a wrong length word, a wrong exponent and a zero modulus", () => {
    const decoded = Buffer.from(publicKeyText.split(/\s+/)[0]!, "base64");
    const withLength = Buffer.from(decoded);
    withLength.writeUInt32LE(63, 0);
    const withExponent = Buffer.from(decoded);
    withExponent.writeUInt32LE(3, 520);
    const zeroModulus = Buffer.from(decoded);
    zeroModulus.fill(0, 8, 264);
    for (const bytes of [withLength, withExponent, zeroModulus])
      expect(parseAndroidPublicKey(bytes.toString("base64"))).toBeNull();
  });
});

describe("verifyTokenSignature", () => {
  const key = parseAndroidPublicKey(publicKeyText)!;

  it("accepts the signature real adb made over the recorded token", () => {
    expect(verifyTokenSignature(key, token, signature)).toBe(true);
  });

  it("refuses the signature with any one byte changed", () => {
    for (const offset of [0, 1, 128, 255]) {
      const changed = Buffer.from(signature);
      changed[offset] = changed[offset]! ^ 0x01;
      expect(verifyTokenSignature(key, token, changed)).toBe(false);
    }
  });

  it("refuses the signature for another token", () => {
    const other = Buffer.from(token);
    other[19] = other[19]! ^ 0x01;
    expect(verifyTokenSignature(key, other, signature)).toBe(false);
  });

  it("refuses a signature made by another key", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const otherKey = parseAndroidPublicKey(androidKey(publicKey, 64))!;
    const otherSignature = sign(privateKey, token);
    expect(verifyTokenSignature(otherKey, token, otherSignature)).toBe(true);
    expect(verifyTokenSignature(key, token, otherSignature)).toBe(false);
  });

  it("refuses a token or signature of the wrong length", () => {
    expect(verifyTokenSignature(key, token.subarray(0, 19), signature)).toBe(
      false,
    );
    expect(verifyTokenSignature(key, token, signature.subarray(1))).toBe(false);
  });

  it("refuses a signature over the bare token (no DigestInfo)", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const otherKey = parseAndroidPublicKey(androidKey(publicKey, 64))!;
    const bare = privateEncrypt(
      { key: privateKey, padding: cryptoConstants.RSA_PKCS1_PADDING },
      token,
    );
    expect(verifyTokenSignature(otherKey, token, bare)).toBe(false);
  });
});
