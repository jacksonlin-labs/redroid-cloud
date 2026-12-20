import { describe, expect, it } from "vitest";

import type { AdbPublicKeySummary } from "@redroid/shared";

import { filterAdbPublicKeys } from "./adb-public-keys.js";

const key = (
  overrides: Partial<AdbPublicKeySummary> &
    Pick<AdbPublicKeySummary, "id" | "title">,
): AdbPublicKeySummary => ({
  fingerprint: "SHA256:aaaa",
  syncStatus: "synced",
  lastErrorCode: null,
  createdAt: "2026-08-22T04:00:00.000Z",
  ...overrides,
});

const keys = [
  key({ id: "1", title: "MacMini", fingerprint: "SHA256:1mXcODWi" }),
  key({ id: "2", title: "test-adb", fingerprint: "SHA256:Ri05I23D" }),
  key({ id: "3", title: "broken", syncStatus: "error" }),
  key({ id: "4", title: "waiting", syncStatus: "delete_pending" }),
];

describe("filterAdbPublicKeys", () => {
  it("returns everything by default", () => {
    expect(
      filterAdbPublicKeys(keys, { query: "", status: "all" }),
    ).toHaveLength(4);
  });

  it("searches the title", () => {
    expect(
      filterAdbPublicKeys(keys, { query: "macmini", status: "all" }).map(
        (item) => item.id,
      ),
    ).toEqual(["1"]);
  });

  it("searches the fingerprint, which is what gets compared by hand", () => {
    expect(
      filterAdbPublicKeys(keys, { query: "Ri05", status: "all" }).map(
        (item) => item.id,
      ),
    ).toEqual(["2"]);
  });

  it("groups delete_pending under the pending filter", () => {
    expect(
      filterAdbPublicKeys(keys, { query: "", status: "pending" }).map(
        (item) => item.id,
      ),
    ).toEqual(["4"]);
  });

  it("combines search and status", () => {
    expect(
      filterAdbPublicKeys(keys, { query: "broken", status: "error" }).map(
        (item) => item.id,
      ),
    ).toEqual(["3"]);
    expect(
      filterAdbPublicKeys(keys, { query: "broken", status: "synced" }),
    ).toEqual([]);
  });
});
