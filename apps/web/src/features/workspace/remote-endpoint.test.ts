import { describe, expect, it } from "vitest";

import {
  countdownLabel,
  remoteEndpointRemainingMs,
} from "./remote-endpoint.js";

const now = Date.parse("2026-08-22T13:00:00.000Z");

describe("remoteEndpointRemainingMs", () => {
  it("reports the time left before the endpoint closes", () => {
    expect(remoteEndpointRemainingMs("2026-08-22T13:04:31.000Z", now)).toBe(
      271_000,
    );
  });

  it("never goes negative once the endpoint has expired", () => {
    expect(remoteEndpointRemainingMs("2026-08-22T12:55:00.000Z", now)).toBe(0);
  });

  it("treats an unparsable expiry as already gone", () => {
    expect(remoteEndpointRemainingMs("not-a-date", now)).toBe(0);
  });
});

describe("countdownLabel", () => {
  it("pads minutes and seconds", () => {
    expect(countdownLabel(271_000)).toBe("04:31");
    expect(countdownLabel(9_000)).toBe("00:09");
  });

  it("rounds up so 00:00 only shows when the endpoint is really gone", () => {
    expect(countdownLabel(1)).toBe("00:01");
    expect(countdownLabel(0)).toBe("00:00");
  });

  it("grows an hours field rather than counting minutes past 60", () => {
    // The endpoint is configurable up to a working day now, so a 480:00 label
    // would be unreadable exactly when the countdown matters least.
    expect(countdownLabel(3_600_000)).toBe("1:00:00");
    expect(countdownLabel(8 * 3_600_000)).toBe("8:00:00");
    expect(countdownLabel(3_599_000)).toBe("59:59");
  });
});
