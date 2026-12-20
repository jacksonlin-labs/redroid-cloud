import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  phase4ClientMessageSchema,
  phase4StableErrorSchema,
} from "./phase4.js";

const envelope = (type: string, payload: Record<string, unknown>) => ({
  version: 1,
  id: "msg_phase5fixture",
  sequence: 1,
  type,
  payload,
});

describe("Phase 5 frozen STF v3.7.9 contract", () => {
  it("accepts the M1 command envelope and keeps BASE-OFF commands absent", () => {
    expect(
      phase4ClientMessageSchema.parse(
        envelope("logcat.start", {
          level: "info",
          filters: {
            pid: null,
            tid: null,
            tag: "Activity",
            text: "ready",
            since: null,
          },
        }),
      ).type,
    ).toBe("logcat.start");
    expect(
      phase4ClientMessageSchema.parse(
        envelope("file.download", { path: "/sdcard/Download/report.txt" }),
      ).type,
    ).toBe("file.download");
    expect(
      phase4ClientMessageSchema.safeParse(
        envelope("input.dpad", { key: "dpad_up" }),
      ).success,
    ).toBe(false);
    expect(phase4StableErrorSchema.parse("VAULT_UNAVAILABLE")).toBe(
      "VAULT_UNAVAILABLE",
    );
  });

  it("records exact worker action names and the no-device-clear boundary", () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL(
          "../fixtures/v3.7.9/worker/phase5-extended.messages.redacted.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as {
      actions: Record<string, string[]>;
      contentBoundary: Record<string, unknown>;
      baseOff: string[];
    };
    expect(fixture.actions.filesystem).toEqual(["fs.list", "fs.retrieve"]);
    expect(fixture.actions.remoteAdb).toEqual([
      "connect.start",
      "connect.stop",
    ]);
    expect(fixture.contentBoundary.logcatDeviceClearOnStart).toBe(false);
    expect(fixture.baseOff).toContain("dpad");
  });
});
