import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

const AAD = "agent.model.api_key.v1";
const MIN_SECRET_LENGTH = 32;
const MIN_API_KEY_LENGTH = 16;
const MASK_PREFIX = "********";

export const assertAgentCredentialSecret = (secret: string): string => {
  if (secret.length < MIN_SECRET_LENGTH)
    throw new Error(
      "REDROID_CLOUD_AGENT_CREDENTIAL_KEY must be at least 32 characters",
    );
  return secret;
};

export const maskApiKey = (plaintext: string): string => {
  if (plaintext.length < MIN_API_KEY_LENGTH)
    throw new Error("apiKey is too short");
  return `${MASK_PREFIX}${plaintext.slice(-4)}`;
};

const encryptionKey = (secret: string): Buffer =>
  createHash("sha256")
    .update(assertAgentCredentialSecret(secret), "utf8")
    .digest();

export const encryptApiKey = (plaintext: string, secret: string): string => {
  const mask = maskApiKey(plaintext);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  cipher.setAAD(Buffer.from(AAD, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    mask,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
};

export const readApiKeyMask = (ciphertext: string): string => {
  const parts = ciphertext.split(":");
  const mask = parts[1];
  if (
    parts.length !== 5 ||
    parts[0] !== "v1" ||
    !mask ||
    !mask.startsWith(MASK_PREFIX)
  )
    throw new Error("agent api key ciphertext is invalid");
  return mask;
};

export const decryptApiKey = (ciphertext: string, secret: string): string => {
  try {
    const parts = ciphertext.split(":");
    const ivB64 = parts[2];
    const tagB64 = parts[3];
    const dataB64 = parts[4];
    if (
      parts.length !== 5 ||
      parts[0] !== "v1" ||
      !ivB64 ||
      !tagB64 ||
      !dataB64
    )
      throw new Error("shape");
    readApiKeyMask(ciphertext);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      encryptionKey(secret),
      Buffer.from(ivB64, "base64url"),
    );
    decipher.setAAD(Buffer.from(AAD, "utf8"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "agent api key ciphertext is invalid"
    )
      throw error;
    throw new Error("agent api key ciphertext is invalid");
  }
};
