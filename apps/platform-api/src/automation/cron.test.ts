import { describe, expect, it } from "vitest";

import { nextCronUtc, parseFiveFieldCron } from "./cron.js";

describe("five-field cron", () => {
  it("computes the next UTC instant in an explicit IANA zone", () => {
    const after = new Date("2026-09-20T03:59:00.000Z");
    const next = nextCronUtc("0 12 * * *", "Asia/Shanghai", after);
    expect(next.toISOString()).toBe("2026-09-20T04:00:00.000Z");
  });

  it("rejects six-field expressions and unknown time zones", () => {
    expect(() => parseFiveFieldCron("0 12 * * * *")).toThrow(/5 段/);
    expect(() => nextCronUtc("0 12 * * *", "Not/AZone", new Date())).toThrow(
      /时区/,
    );
  });
});
