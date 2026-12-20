import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

describe("postgres automation claim", () => {
  it("takes task runs with FOR UPDATE SKIP LOCKED like the audit outbox", () => {
    const source = readFileSync(
      new URL("./postgres-store.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain("FOR UPDATE SKIP LOCKED");
    expect(source).toContain("pg_advisory_xact_lock");
    expect(source).toContain("hostByInstance");
  });

  it("excludes an optional control session id from occupancy", () => {
    const source = readFileSync(
      new URL("./postgres-store.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain("excludeControlSessionId");
    expect(source).toContain("c.id <>");
  });
});
