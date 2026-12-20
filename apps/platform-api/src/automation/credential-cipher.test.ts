import { describe, expect, it } from "vitest";

import {
  assertAgentCredentialSecret,
  decryptApiKey,
  encryptApiKey,
  maskApiKey,
  readApiKeyMask,
} from "./credential-cipher.js";

const secret = "t17-agent-credential-secret-key!!!!";
const apiKey = "sk-ant-test-PLAINTEXT-KEY-LEAK-PROBE-9f3c";

describe("T17 credential cipher", () => {
  it("round-trips a key and exposes the mask without decrypting", () => {
    const ciphertext = encryptApiKey(apiKey, secret);
    expect(ciphertext).not.toContain(apiKey);
    expect(readApiKeyMask(ciphertext)).toBe("********9f3c");
    expect(decryptApiKey(ciphertext, secret)).toBe(apiKey);
  });

  it("rejects short secrets and keys before encrypting", () => {
    expect(() => assertAgentCredentialSecret("too-short")).toThrow(
      /32 characters/,
    );
    expect(() => maskApiKey("short")).toThrow(/too short/);
    expect(() => encryptApiKey(apiKey, "too-short")).toThrow(/32 characters/);
  });

  it("does not put the plaintext into decrypt error messages", () => {
    const ciphertext = encryptApiKey(apiKey, secret);
    const tampered = `${ciphertext.slice(0, -2)}aa`;
    expect(() => decryptApiKey(tampered, secret)).toThrow(
      "agent api key ciphertext is invalid",
    );
    try {
      decryptApiKey(tampered, secret);
    } catch (error) {
      const serialized = JSON.stringify(
        error,
        Object.getOwnPropertyNames(error),
      );
      expect(serialized).not.toContain(apiKey);
      expect(String(error)).not.toContain(apiKey);
    }
    expect(() => decryptApiKey(ciphertext, `${secret}xxxx`)).toThrow(
      "agent api key ciphertext is invalid",
    );
    try {
      decryptApiKey(ciphertext, `${secret}xxxx`);
    } catch (error) {
      expect(String(error)).not.toContain(apiKey);
    }
  });
});
