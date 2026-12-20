import { describe, expect, it } from "vitest";

import { PlatformError } from "../auth/errors.js";
import {
  assertPublicWebhookUrl,
  assertResolvedWebhookTarget,
  isBlockedWebhookHost,
  parseAllowedPrivateCidrs,
} from "./webhook-url.js";

describe("webhook SSRF guard", () => {
  it("rejects loopback, RFC1918, link-local, CGNAT and localhost names", () => {
    const blocked = [
      "http://127.0.0.1/hook",
      "http://10.0.0.8/hook",
      "http://192.168.1.1/hook",
      "http://172.16.4.4/hook",
      "http://169.254.169.254/latest",
      "http://100.64.1.1/hook",
      "http://localhost/hook",
      "http://[::1]/hook",
      "https://metadata.google.internal/",
    ];
    for (const url of blocked) {
      expect(() => assertPublicWebhookUrl(url)).toThrow(PlatformError);
      try {
        assertPublicWebhookUrl(url);
      } catch (error) {
        expect(error).toMatchObject({
          code: expect.stringMatching(/ENDPOINT_NOT_ALLOWED|VALIDATION_FAILED/),
        });
      }
    }
    expect(isBlockedWebhookHost("127.0.0.1")).toBe(true);
    expect(isBlockedWebhookHost("8.8.8.8")).toBe(false);
  });

  it("accepts a public https URL and still rejects it after resolving to a private A record", async () => {
    const url = assertPublicWebhookUrl("https://hooks.example.test/jobs");
    expect(url.hostname).toBe("hooks.example.test");
    await expect(
      assertResolvedWebhookTarget(url, async () => [
        { address: "10.1.2.3", family: 4 },
      ]),
    ).rejects.toMatchObject({ code: "ENDPOINT_NOT_ALLOWED" });
    await expect(
      assertResolvedWebhookTarget(url, async () => [
        { address: "1.1.1.1", family: 4 },
      ]),
    ).resolves.toBeUndefined();
  });

  it("lets an operator allow a LAN receiver, and nothing else", async () => {
    const allowed = parseAllowedPrivateCidrs(" 192.168.10.145/32 ,10.9.0.0/16");
    expect(allowed.map((cidr) => cidr.text)).toEqual([
      "192.168.10.145/32",
      "10.9.0.0/16",
    ]);
    expect(
      assertPublicWebhookUrl("http://192.168.10.145:8080/hook", allowed)
        .hostname,
    ).toBe("192.168.10.145");
    expect(isBlockedWebhookHost("10.9.3.4", allowed)).toBe(false);
    // Neighbours, loopback and names stay blocked.
    for (const host of ["192.168.10.144", "127.0.0.1", "localhost"])
      expect(isBlockedWebhookHost(host, allowed)).toBe(true);
    // A name resolving into the allowed range is accepted after resolution.
    await expect(
      assertResolvedWebhookTarget(
        new URL("http://hooks.lan.test/x"),
        async () => [{ address: "192.168.10.145", family: 4 }],
        allowed,
      ),
    ).resolves.toBeUndefined();
    expect(parseAllowedPrivateCidrs(undefined)).toEqual([]);
    expect(parseAllowedPrivateCidrs("  ")).toEqual([]);
  });

  it("refuses allowlist entries that are malformed, too wide, or link-local", () => {
    for (const bad of [
      "192.168.10.145",
      "192.168.10.300/32",
      "0.0.0.0/0",
      "10.0.0.0/7",
      "169.254.169.254/32",
      "160.0.0.0/4",
    ])
      expect(() => parseAllowedPrivateCidrs(bad)).toThrow();
  });
});
