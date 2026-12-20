import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { isoTimestamp, isoTimestampOrNull } from "./timestamps.js";

const directory = fileURLToPath(new URL(".", import.meta.url));
// `value instanceof Date ? value.toISOString() : value` hands Postgres text
// through untouched; every row timestamp goes through isoTimestamp instead.
const passThrough = /instanceof Date\s*\?[^:]*:\s*value\s*;/;

describe("row timestamps", () => {
  it("turns Postgres timestamptz text into ISO", () => {
    expect(isoTimestamp("2026-09-24 06:40:57.551+00")).toBe(
      "2026-09-24T06:40:57.551Z",
    );
    expect(isoTimestamp("2026-09-24 14:40:57+08")).toBe(
      "2026-09-24T06:40:57.000Z",
    );
    expect(isoTimestamp(new Date("2026-09-24T06:40:57.551Z"))).toBe(
      "2026-09-24T06:40:57.551Z",
    );
    expect(isoTimestampOrNull(null)).toBeNull();
    expect(() => isoTimestamp("not a time")).toThrow(TypeError);
  });

  it("compares as time once normalized, not as text", () => {
    const expiresAt = isoTimestamp("2026-09-24 06:40:57.551+00");
    // Four hours before expiry the artifact is live; the raw text said expired.
    const now = "2026-09-24T02:40:57.551Z";
    expect("2026-09-24 06:40:57.551+00" <= now).toBe(true);
    expect(expiresAt <= now).toBe(false);
  });

  it("no automation source passes a row timestamp through unconverted", () => {
    const offenders = readdirSync(directory)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .filter((name) =>
        passThrough.test(readFileSync(`${directory}${name}`, "utf8")),
      );
    expect(offenders).toEqual([]);
  });
});
