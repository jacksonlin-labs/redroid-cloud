import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Deployments with the systemd cleanup timer turn the in-process cleanup off
// (REDROID_CLOUD_IN_PROCESS_CLEANUP_ENABLED=false). On LAN that left expired
// automation artifacts and contents on disk for good: the external job only
// purged sessions. Whatever the in-process timer purges, the job must too.
const source = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const cleanupEvents = (text: string) =>
  new Set(
    [...text.matchAll(/"(platform\.[a-z-]+-cleanup)"/g)].map(
      (match) => match[1],
    ),
  );

describe("external cleanup parity", () => {
  it("purges everything the in-process cleanup timer purges", () => {
    const inProcess = cleanupEvents(source("../server.ts"));
    const external = cleanupEvents(source("./cleanup-sessions.ts"));
    expect(inProcess.size).toBeGreaterThanOrEqual(3);
    expect([...inProcess].filter((event) => !external.has(event))).toEqual([]);
  });
});
