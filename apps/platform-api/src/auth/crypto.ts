import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import argon2 from "argon2";

export const hashOpaqueSecret = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

export const createOpaqueSecret = (): string =>
  randomBytes(32).toString("base64url");

export const createTemporaryPassword = (): string =>
  randomBytes(4).toString("hex");

export const hashPassword = (password: string): Promise<string> =>
  argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });

export const verifyPassword = async (
  hash: string,
  password: string,
): Promise<boolean> => {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
};

export const safeHashEquals = (left: string, right: string): boolean => {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
};
