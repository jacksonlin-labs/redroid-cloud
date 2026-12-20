import { describe, expect, it } from "vitest";

import { adbKeyChallengeFrom } from "./adb-key-challenge.js";

const fingerprint = "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf";

describe("adbKeyChallengeFrom", () => {
  it("keeps a legacy challenge's fingerprint and title only (the key is pasted)", () => {
    expect(
      adbKeyChallengeFrom({ fingerprint, title: " user@laptop " }),
    ).toEqual({ fingerprint, title: "user@laptop" });
  });

  it("prefills the native relay's key and source address", () => {
    expect(
      adbKeyChallengeFrom({
        fingerprint,
        title: "user@laptop",
        publicKey: "QAAAANGpwyXP+/w==",
        remoteAddress: "192.168.10.88",
      }),
    ).toEqual({
      fingerprint,
      title: "user@laptop",
      publicKey: "QAAAANGpwyXP+/w==",
      remoteAddress: "192.168.10.88",
    });
  });

  it("drops a public key that is not base64 or too long", () => {
    for (const publicKey of ["QAAA <b>", "A".repeat(1025)])
      expect(
        adbKeyChallengeFrom({ fingerprint, title: "t", publicKey }),
      ).not.toHaveProperty("publicKey");
  });

  it.each([
    ["no payload", null],
    ["a bad fingerprint", { fingerprint: "zz", title: "t" }],
    ["an empty title", { fingerprint, title: "  " }],
    ["a long title", { fingerprint, title: "t".repeat(129) }],
  ])("refuses %s", (_name, payload) => {
    expect(adbKeyChallengeFrom(payload)).toBeNull();
  });
});
