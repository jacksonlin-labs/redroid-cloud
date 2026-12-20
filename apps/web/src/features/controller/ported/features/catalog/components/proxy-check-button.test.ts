import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import {
  proxyCheckDetail,
  proxyCheckFailureLabel,
  proxyCheckReady,
  proxyEgressRows,
} from "./proxy-check-button";

describe("network connectivity check", () => {
  it("needs an address before it can probe anything but a direct exit", () => {
    expect(proxyCheckReady({ mode: "none" })).toBe(true);
    expect(proxyCheckReady({ mode: "http", host: "  ", port: 3128 })).toBe(
      false,
    );
    expect(proxyCheckReady({ mode: "socks5", host: "proxy.internal" })).toBe(
      false,
    );
    expect(
      proxyCheckReady({ mode: "socks5", host: "proxy.internal", port: 1080 }),
    ).toBe(true);
  });

  it("distinguishes an upstream that is down from one that says no", () => {
    expect(proxyCheckFailureLabel("PROXY_UNREACHABLE")).toBe(
      i18n.t("catalog.proxy.failureUnreachable"),
    );
    expect(proxyCheckFailureLabel("PROXY_REJECTED")).toBe(
      i18n.t("catalog.proxy.failureRejected"),
    );
    expect(proxyCheckFailureLabel("TARGET_UNREACHABLE")).toBe(
      i18n.t("catalog.proxy.failureTarget"),
    );
    // An unknown code must still read as a failure rather than as an empty cell.
    expect(proxyCheckFailureLabel(undefined)).toBe(
      i18n.t("catalog.proxy.failureGeneric"),
    );
  });

  it("appends the raw detail to the translated reason, never replaces it", () => {
    expect(
      proxyCheckDetail({
        reachable: false,
        latencyMs: 5001,
        target: "www.gstatic.com:443",
        failure: "TIMED_OUT",
        detail: "context deadline exceeded",
        checkedAt: "2026-09-16T00:00:00Z",
      }),
    ).toBe(
      i18n.t("catalog.proxy.detail", {
        reason: i18n.t("catalog.proxy.failureTimeout"),
        detail: "context deadline exceeded",
      }),
    );
    expect(
      proxyCheckDetail({
        reachable: true,
        latencyMs: 42,
        target: "www.gstatic.com:443",
        checkedAt: "2026-09-16T00:00:00Z",
      }),
    ).toBe(i18n.t("catalog.proxy.via", { target: "www.gstatic.com:443" }));
  });

  it("names the exit address once the lookup answered", () => {
    expect(
      proxyCheckDetail({
        reachable: true,
        latencyMs: 42,
        target: "www.gstatic.com:443",
        egress: { ip: "203.0.113.7", country: "JP" },
        checkedAt: "2026-09-16T00:00:00Z",
      }),
    ).toBe(
      i18n.t("catalog.proxy.egressSummary", {
        ip: "203.0.113.7",
        country: " · JP",
      }),
    );
  });

  it("lists the egress fields it has and drops the blanks", () => {
    expect(
      proxyEgressRows({
        ip: "203.0.113.7",
        city: "Tokyo",
        region: " ",
        org: "AS64500 Example",
      }),
    ).toEqual([
      [i18n.t("catalog.proxy.ip"), "203.0.113.7"],
      [i18n.t("catalog.proxy.city"), "Tokyo"],
      [i18n.t("catalog.proxy.org"), "AS64500 Example"],
    ]);
  });
});
