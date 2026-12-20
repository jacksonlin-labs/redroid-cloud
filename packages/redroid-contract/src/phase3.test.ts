import { describe, expect, it } from "vitest";

import { stfAdbPublicKeySchema, stfStableErrorCodeSchema } from "./phase3.js";

describe("STF v3.7.9 Phase 3 contracts", () => {
  it("accepts public keys only and keeps stable error codes closed", () => {
    const adbPublicKey = `${Buffer.alloc(524, 1).toString("base64")} phase3@acceptance`;
    expect(
      stfAdbPublicKeySchema.parse({
        title: "acceptance",
        publicKey: adbPublicKey,
      }).title,
    ).toBe("acceptance");
    expect(() =>
      stfAdbPublicKeySchema.parse({
        title: "private",
        publicKey: "-----BEGIN OPENSSH PRIVATE KEY-----",
      }),
    ).toThrow();
    expect(() => stfStableErrorCodeSchema.parse("STF_RAW_500")).toThrow();
  });
});
