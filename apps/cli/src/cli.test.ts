import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { activeSessionFor, apiErrorFrom } from "./client.js";
import { configExpired, readConfig, writeConfig } from "./config.js";
import { parseArgv } from "./main.js";

const directories: string[] = [];
const useTempConfig = () => {
  const directory = mkdtempSync(join(tmpdir(), "redroid-cli-"));
  directories.push(directory);
  process.env.REDROID_CLI_CONFIG = join(directory, "config.json");
  return process.env.REDROID_CLI_CONFIG;
};

afterEach(() => {
  delete process.env.REDROID_CLI_CONFIG;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("parseArgv", () => {
  it("separates the command and its target from the flags", () => {
    const parsed = parseArgv(["connect", "ins-a", "--insecure"]);
    expect(parsed.positional).toEqual(["connect", "ins-a"]);
    expect(parsed.flags.get("insecure")).toBe(true);
  });

  it("reads a flag's value only when it is not another flag", () => {
    const parsed = parseArgv(["login", "--url", "https://x", "--insecure"]);
    expect(parsed.flags.get("url")).toBe("https://x");
    expect(parsed.flags.get("insecure")).toBe(true);
  });
});

describe("stored config", () => {
  it("writes the session 0600 and reads it back", () => {
    const path = useTempConfig();
    const config = {
      baseUrl: "https://platform.invalid",
      sessionToken: "s".repeat(48),
      expiresAt: "2026-08-26T00:00:00.000Z",
      insecure: false,
    };
    writeConfig(config);
    expect(readConfig()).toEqual(config);
    // The file holds a live session token; group or world read would hand it
    // to every other account on a shared build box.
    expect(statSync(path).mode & 0o077).toBe(0);
  });

  it("treats a missing or unreadable config as not logged in", () => {
    useTempConfig();
    expect(readConfig()).toBeNull();
  });

  it("expires a session at its absolute deadline", () => {
    const config = {
      baseUrl: "https://platform.invalid",
      sessionToken: "s".repeat(48),
      expiresAt: "2026-08-26T00:00:00.000Z",
      insecure: false,
    };
    expect(configExpired(config, Date.parse("2026-08-25T23:59:59Z"))).toBe(
      false,
    );
    expect(configExpired(config, Date.parse("2026-08-26T00:00:01Z"))).toBe(
      true,
    );
    expect(configExpired({ ...config, expiresAt: "nonsense" }, 0)).toBe(true);
  });
});

describe("session reuse", () => {
  const session = (instanceId: string, status: string) =>
    ({ id: `sess-${instanceId}`, instanceId, status }) as never;

  it("reuses the operator's own active session rather than acquiring a second", () => {
    const sessions = [
      session("ins-a", "released"),
      session("ins-b", "active"),
      session("ins-a", "active"),
    ];
    expect(activeSessionFor(sessions, "ins-a")).toMatchObject({
      id: "sess-ins-a",
      status: "active",
    });
    expect(activeSessionFor(sessions, "ins-c")).toBeNull();
  });
});

describe("apiErrorFrom", () => {
  it("surfaces the platform's own error code instead of a bare status", () => {
    const error = apiErrorFrom(409, {
      error: { code: "CONTROL_SESSION_NOT_ACTIVE", message: "控制会话不可用" },
    });
    expect(error.code).toBe("CONTROL_SESSION_NOT_ACTIVE");
    expect(error.message).toBe("控制会话不可用");
  });

  it("falls back when the body is not the platform envelope", () => {
    expect(apiErrorFrom(502, "<html>bad gateway</html>")).toMatchObject({
      code: "REQUEST_FAILED",
      message: "HTTP 502",
    });
  });
});
