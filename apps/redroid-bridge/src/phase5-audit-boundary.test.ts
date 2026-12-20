import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

// The device-side cases live in the native backends (SR-T2, SR-T37); the
// boundary applies to them and to the gateway's failure audit.
const sources = [
  "./phase4-gateway.ts",
  ...readdirSync(new URL(".", import.meta.url))
    .filter((name) => /^native-[a-z-]+\.ts$/.test(name))
    .filter((name) => !name.endsWith(".test.ts"))
    .map((name) => `./${name}`),
];
const gateway = sources
  .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
  .join("\n");

describe("Phase 5 content audit boundary", () => {
  it("reads every native backend", () => {
    expect(sources).toEqual(
      expect.arrayContaining([
        "./native-commands.ts",
        "./native-files.ts",
        "./native-logcat.ts",
        "./native-remote-adb.ts",
        "./native-screen.ts",
      ]),
    );
  });

  it("keeps logcat, screenshot, file, account and remote ADB content out of audit and telemetry", () => {
    expect(gateway).not.toMatch(
      /audit\(\s*"stf\.control\.(?:logcat|screenshot|file|store-account|remote-debug)[^"]*",\s*\{[^}]*\b(?:text|path|account|endpoint|remoteAddress|tag)\b/,
    );
    expect(gateway).not.toMatch(
      /metrics\?\.\(\s*\{[^}]*\b(?:text|path|account|endpoint|remoteAddress|tag)\b/,
    );
    expect(gateway).not.toContain("metadata: { account:");
    expect(gateway).not.toContain("metadata: { path:");
    expect(gateway).not.toContain("metadata: { endpoint:");
  });

  it("audits only bounded action metadata for Phase 5 content operations", () => {
    expect(gateway).toContain('audit("stf.control.logcat-export", {');
    expect(gateway).toContain('audit("stf.control.screenshot-capture", {');
    expect(gateway).toContain('audit("stf.control.file-download", {');
    // The endpoint address still must not be audited; its lifetime is a
    // plain number and says nothing about the device or the operator.
    expect(gateway).toContain('audit("stf.control.remote-debug-open", {');
    expect(gateway).toContain("ttlSeconds: Math.max(");
  });
});
