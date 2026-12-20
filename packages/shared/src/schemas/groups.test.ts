import { describe, expect, it } from "vitest";

import {
  groupClassSchema,
  groupSummarySchema,
  groupWriteRequestSchema,
} from "./phase3.js";

/**
 * Groups moved out of STF into Postgres, and these rules moved with them.
 *
 * They used to be covered only by the STF contract package, against
 * stfGroupWriteSchema and stfGroupSchema — surfaces the platform no longer
 * calls. The invariants are ours now: the class list is a wire-visible enum,
 * and the schedule rules are enforced here as well as by CHECK constraints in
 * migration 0010.
 */
describe("group contracts", () => {
  const write = (over: Record<string, unknown> = {}) => ({
    name: "regression",
    class: "once",
    state: "ready",
    schedule: {
      startAt: "2026-08-10T01:00:00Z",
      stopAt: "2026-08-10T05:00:00Z",
      repetitions: 0,
      displayTimeZone: "UTC",
    },
    instanceIds: [],
    memberUserIds: [],
    ...over,
  });

  it("keeps the quaterly misspelling STF introduced", () => {
    // Inherited from STF and now part of our own API. Correcting it would break
    // every stored group and every client that has the value.
    expect(groupClassSchema.options).toContain("quaterly");
    expect(groupClassSchema.parse("quaterly")).toBe("quaterly");
    expect(() => groupClassSchema.parse("quarterly")).toThrow();
  });

  it("accepts a scheduled group and one with no window at all", () => {
    expect(
      groupWriteRequestSchema.parse(write({ class: "quaterly" })).class,
    ).toBe("quaterly");
    expect(
      groupWriteRequestSchema.parse(
        write({
          schedule: {
            startAt: null,
            stopAt: null,
            repetitions: 0,
            displayTimeZone: "UTC",
          },
        }),
      ).schedule.startAt,
    ).toBeNull();
  });

  it("rejects inverted, equal and half-present schedules", () => {
    const schedule = (startAt: string | null, stopAt: string | null) =>
      write({
        schedule: { startAt, stopAt, repetitions: 0, displayTimeZone: "UTC" },
      });

    expect(() =>
      groupWriteRequestSchema.parse(
        schedule("2026-08-10T05:00:00Z", "2026-08-10T01:00:00Z"),
      ),
    ).toThrow();
    // A zero-length window would be a group that is never active.
    expect(() =>
      groupWriteRequestSchema.parse(
        schedule("2026-08-10T05:00:00Z", "2026-08-10T05:00:00Z"),
      ),
    ).toThrow();
    expect(() =>
      groupWriteRequestSchema.parse(schedule("2026-08-10T05:00:00Z", null)),
    ).toThrow();
    expect(() =>
      groupWriteRequestSchema.parse(schedule(null, "2026-08-10T05:00:00Z")),
    ).toThrow();
  });

  it("rejects a name STF's own pattern would have rejected", () => {
    expect(() => groupWriteRequestSchema.parse(write({ name: "" }))).toThrow();
    expect(() =>
      groupWriteRequestSchema.parse(write({ name: "a".repeat(51) })),
    ).toThrow();
    expect(() =>
      groupWriteRequestSchema.parse(write({ name: "bad<name>" })),
    ).toThrow();
  });

  it("requires a summary to carry the platform system owner and a version", () => {
    const summary = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "regression",
      class: "once" as const,
      state: "ready" as const,
      active: false,
      schedule: {
        startAt: "2026-08-10T01:00:00Z",
        stopAt: "2026-08-10T05:00:00Z",
        repetitions: 0,
        displayTimeZone: "UTC",
      },
      instanceIds: [],
      memberUserIds: [],
      technicalOwner: "platform-system-owner" as const,
      observedAt: "2026-08-10T00:00:00Z",
      freshness: "fresh" as const,
      version: "abc123",
    };
    expect(groupSummarySchema.parse(summary).technicalOwner).toBe(
      "platform-system-owner",
    );
    // The optimistic-concurrency token is what updateGroup compares; a summary
    // without it would make the version check silently vacuous.
    const { version: _version, ...withoutVersion } = summary;
    expect(() => groupSummarySchema.parse(withoutVersion)).toThrow();
  });
});
