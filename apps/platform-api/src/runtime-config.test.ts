import { describe, expect, it } from "vitest";

import {
  booleanSetting,
  DEFAULT_MOBILE_DIAGNOSTICS_DIR,
  DEFAULT_MOBILE_RELEASES_DIR,
  listSetting,
  mobileRuntimePaths,
  positiveIntegerSetting,
  requiredSetting,
} from "./runtime-config.js";

describe("Platform API runtime configuration", () => {
  it("parses required, list, and positive integer settings", () => {
    const environment = { REQUIRED: "value", LIST: "a, b", NUMBER: "42" };
    expect(requiredSetting(environment, "REQUIRED")).toBe("value");
    expect(listSetting(environment, "LIST")).toEqual(["a", "b"]);
    expect(positiveIntegerSetting(environment, "NUMBER", 1)).toBe(42);
  });

  it("requires an explicit boolean spelling for singleton cleanup", () => {
    expect(booleanSetting({}, "CLEANUP", true)).toBe(true);
    expect(booleanSetting({ CLEANUP: "false" }, "CLEANUP", true)).toBe(false);
    expect(() => booleanSetting({ CLEANUP: "1" }, "CLEANUP", true)).toThrow(
      "CLEANUP must be exactly true or false",
    );
  });

  it("defaults mobile directories and leaves TLS paths unconfigured", () => {
    expect(mobileRuntimePaths({})).toEqual({
      releasesDir: DEFAULT_MOBILE_RELEASES_DIR,
      diagnosticsDir: DEFAULT_MOBILE_DIAGNOSTICS_DIR,
      tlsAnchorPath: null,
      tlsServerCertPath: null,
    });
    expect(
      mobileRuntimePaths({
        RC_MOBILE_RELEASES_DIR: "/releases",
        RC_MOBILE_DIAGNOSTICS_DIR: "  ",
        RC_TLS_ANCHOR_PATH: "/tls/anchor.pem",
        RC_TLS_SERVER_CERT_PATH: "/tls/server.pem",
      }),
    ).toEqual({
      releasesDir: "/releases",
      diagnosticsDir: DEFAULT_MOBILE_DIAGNOSTICS_DIR,
      tlsAnchorPath: "/tls/anchor.pem",
      tlsServerCertPath: "/tls/server.pem",
    });
  });
});
