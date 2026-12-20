import { describe, expect, it } from "vitest";
import { apiTokenCreateSchema, PERMISSIONS } from "@redroid/shared";

import {
  cliLoginCommand,
  expiresAtFor,
  scopesForPreset,
  tokenState,
} from "./api-tokens";

describe("API token presets", () => {
  const permissions = [
    "cloud:instance:list",
    "control:input:send",
    "dashboard:view",
    "automation:job:run",
    "automation:job:view",
    "control:clipboard:read",
    "cloud:instance:list",
  ];

  it("offers the caller's own permissions, de-duplicated, as the full preset", () => {
    expect(scopesForPreset(permissions, "full")).toEqual([
      "automation:job:run",
      "automation:job:view",
      "cloud:instance:list",
      "control:clipboard:read",
      "control:input:send",
      "dashboard:view",
    ]);
  });

  it("keeps only codes that look, never ones that act, in the read-only preset", () => {
    expect(scopesForPreset(permissions, "readonly")).toEqual([
      "automation:job:view",
      "cloud:instance:list",
      "control:clipboard:read",
      "dashboard:view",
    ]);
  });

  it("computes expiry from now, or none", () => {
    const now = new Date("2026-09-24T00:00:00.000Z");
    expect(expiresAtFor("30d", now)).toBe("2026-10-24T00:00:00.000Z");
    expect(expiresAtFor("365d", now)).toBe("2027-09-24T00:00:00.000Z");
    expect(expiresAtFor("never", now)).toBeNull();
  });

  it("builds the CLI login line and classifies token state", () => {
    expect(cliLoginCommand("https://192.168.10.144", "rdp_x")).toBe(
      "redroid login --url https://192.168.10.144 --token rdp_x",
    );
    const now = new Date("2026-09-24T00:00:00.000Z");
    expect(tokenState({ revokedAt: null, expiresAt: null }, now)).toBe(
      "active",
    );
    expect(
      tokenState(
        { revokedAt: null, expiresAt: "2026-09-23T00:00:00.000Z" },
        now,
      ),
    ).toBe("expired");
    expect(
      tokenState(
        {
          revokedAt: "2026-09-20T00:00:00.000Z",
          expiresAt: "2026-09-23T00:00:00.000Z",
        },
        now,
      ),
    ).toBe("revoked");
  });
});

describe("creating a token for the whole account", () => {
  it("accepts every permission code the catalog has", () => {
    // LAN: an admin's "same as my account" preset is the full catalog, and a
    // 64-scope cap made the create button fail before any request was sent.
    const all = scopesForPreset(Object.values(PERMISSIONS), "full");
    expect(all.length).toBeGreaterThan(64);
    expect(
      apiTokenCreateSchema.safeParse({
        name: "whole-account",
        scopes: all,
        expiresAt: null,
      }).success,
    ).toBe(true);
  });
});
