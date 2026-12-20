import { describe, expect, it } from "vitest";

import type { ControlSession } from "@redroid/shared";

import {
  heartbeatOutcome,
  ownActiveControlSessionIds,
} from "./control-session-keepalive.js";

const session = (
  id: string,
  userId: string,
  status: ControlSession["status"],
): ControlSession => ({
  id,
  userId,
  instanceId: `instance-${id}`,
  status,
  startedAt: "2026-08-20T04:00:00.000Z",
  lastHeartbeatAt: "2026-08-20T04:00:00.000Z",
  releasedAt: null,
  reason: null,
  capabilities: { control: "supported", dataPlane: "redroid-control-v1" },
});

describe("control session keepalive policy", () => {
  it("heartbeats only the current user's active sessions", () => {
    const own = "00000000-0000-4000-8000-000000000001";
    const other = "00000000-0000-4000-8000-000000000002";
    expect(
      ownActiveControlSessionIds(
        [
          session("00000000-0000-4000-8000-000000000013", own, "released"),
          session("00000000-0000-4000-8000-000000000012", other, "active"),
          session("00000000-0000-4000-8000-000000000011", own, "active"),
        ],
        own,
      ),
    ).toEqual(["00000000-0000-4000-8000-000000000011"]);
  });

  /**
   * The component used to invalidate the session list on any rejected
   * heartbeat. The refetch re-rendered it, the effect re-ran and fired another
   * heartbeat straight away, which failed the same way — a measured ~330
   * requests a second against a live host, with every button in the app
   * unresponsive while it ran.
   */
  describe("heartbeat outcome", () => {
    const rejected = (code: string) => ({
      status: "rejected" as const,
      reason: Object.assign(new Error(code), { code }),
    });
    const ok = { status: "fulfilled" as const, value: undefined };
    const ids = ["a", "b"];

    it("abandons a session this browser session cannot beat", () => {
      // Another of the user's browser sessions holds it; retrying never wins.
      expect(
        heartbeatOutcome(
          ids,
          [rejected("CONTROL_SESSION_NOT_ACTIVE"), ok],
          10_000,
          0,
          15_000,
        ),
      ).toEqual({ abandon: ["a"], invalidate: false });
    });

    it("never refetches in the same pass that abandons one", () => {
      // Doing both is what closed the loop: give up AND re-read, so the next
      // render fires again immediately.
      expect(
        heartbeatOutcome(
          ids,
          [rejected("CONTROL_SESSION_NOT_ACTIVE"), rejected("CSRF_INVALID")],
          10_000,
          0,
          15_000,
        ).invalidate,
      ).toBe(false);
    });

    it("refetches for a failure that may pass, but not faster than the interval", () => {
      expect(
        heartbeatOutcome(ids, [rejected("CSRF_INVALID"), ok], 20_000, 0, 15_000)
          .invalidate,
      ).toBe(true);
      // A second failure moments later must not trigger another refetch.
      expect(
        heartbeatOutcome(
          ids,
          [rejected("CSRF_INVALID"), ok],
          20_050,
          20_000,
          15_000,
        ).invalidate,
      ).toBe(false);
    });

    it("does nothing when every heartbeat lands", () => {
      expect(heartbeatOutcome(ids, [ok, ok], 99_000, 0, 15_000)).toEqual({
        abandon: [],
        invalidate: false,
      });
    });
  });
});
