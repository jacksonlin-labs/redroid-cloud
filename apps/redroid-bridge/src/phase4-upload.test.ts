import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import {
  DEFAULT_PHASE4_APK_MAX_BYTES,
  Phase4UploadRegistry,
} from "./phase4-upload.js";

const directories: string[] = [];
const directory = () => {
  const value = mkdtempSync(join(tmpdir(), "redroid-upload-test-"));
  directories.push(value);
  return value;
};

const grant = (
  overrides: Partial<Phase4TicketGrant> = {},
): Phase4TicketGrant => ({
  protocol: "redroid-control-v1",
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "instance-a",
  serial: "redroid-a",
  capabilities: ["apps.install"],
  expiresAt: "2026-08-11T12:00:00.000Z",
  correlationId: "correlation-a",
  ...overrides,
});

afterEach(() => {
  for (const value of directories.splice(0))
    rmSync(value, { recursive: true, force: true });
});

describe("Phase4UploadRegistry", () => {
  it("accepts the configured product boundary above 300 MiB", () => {
    expect(DEFAULT_PHASE4_APK_MAX_BYTES).toBe(2 * 1024 * 1024 * 1024);
    expect(301 * 1024 * 1024).toBeLessThan(DEFAULT_PHASE4_APK_MAX_BYTES);
  });
  it("persists a bound upload and recovers its terminal state after restart", () => {
    const path = directory();
    const first = new Phase4UploadRegistry(path);
    const id = first.put({
      grant: grant(),
      href: "/s/apk/resource/app",
      manifest: { package: "example.app" },
      fileName: "app.apk",
      size: 1024,
      launch: false,
      contentSha256: "a".repeat(64),
    });
    first.begin(id, grant());
    first.complete(id, "installed");

    const recovered = new Phase4UploadRegistry(path);
    expect(recovered.list(grant())).toEqual([
      expect.objectContaining({
        uploadRef: id,
        state: "installed",
        errorCode: null,
      }),
    ]);
  });

  it("derives a real per-target installed app from the STF upload manifest and removes it after uninstall", () => {
    const registry = new Phase4UploadRegistry(directory());
    const id = registry.put({
      grant: grant(),
      href: "/s/apk/resource/app",
      manifest: {
        package: "example.app",
        application: {
          launcherActivities: [{ name: ".MainActivity" }],
        },
      },
      fileName: "app.apk",
      size: 1024,
      launch: false,
      contentSha256: "a".repeat(64),
    });
    registry.begin(id, grant());
    registry.complete(id, "installed");

    expect(registry.installedApplications(grant())).toEqual([
      {
        packageName: "example.app",
        name: "example.app",
        system: false,
        activities: [".MainActivity"],
      },
    ]);
    expect(
      registry.installedApplications(grant({ serial: "redroid-b" })),
    ).toEqual([]);

    registry.markUninstalled("example.app", grant());
    expect(registry.installedApplications(grant())).toEqual([]);
    expect(registry.list(grant())).toEqual([]);
  });

  it("rejects cross-user and cross-target use of an opaque upload reference", () => {
    const registry = new Phase4UploadRegistry(directory());
    const id = registry.put({
      grant: grant(),
      href: "/s/apk/resource/app",
      manifest: { package: "example.app" },
      fileName: "app.apk",
      size: 1024,
      launch: false,
      contentSha256: "a".repeat(64),
    });
    expect(() =>
      registry.begin(
        id,
        grant({ userId: "44444444-4444-4444-8444-444444444444" }),
      ),
    ).toThrow("upload target mismatch");
    expect(() => registry.begin(id, grant({ serial: "redroid-b" }))).toThrow(
      "upload target mismatch",
    );
  });

  it("converges an interrupted worker install to a diagnostic failure after restart", () => {
    const path = directory();
    const first = new Phase4UploadRegistry(path);
    const id = first.put({
      grant: grant(),
      href: "/s/apk/resource/interrupted",
      manifest: { package: "example.interrupted" },
      fileName: "interrupted.apk",
      size: 4096,
      launch: false,
      contentSha256: "d".repeat(64),
    });
    first.begin(id, grant());

    const recovered = new Phase4UploadRegistry(path);
    expect(recovered.list(grant())).toContainEqual(
      expect.objectContaining({
        uploadRef: id,
        state: "failed",
        errorCode: "STF_WORKER_UNAVAILABLE",
      }),
    );
  });

  it("enforces one active browser upload per control session", () => {
    const registry = new Phase4UploadRegistry(directory());
    registry.startUpload(grant());
    expect(() => registry.startUpload(grant())).toThrow(
      "upload concurrency limit",
    );
    registry.finishUpload(grant());
    expect(() => registry.startUpload(grant())).not.toThrow();
  });

  it("cancels only before dispatch and never fakes a worker install cancel", () => {
    const registry = new Phase4UploadRegistry(directory());
    const pending = registry.put({
      grant: grant(),
      href: "/s/apk/resource/pending",
      manifest: { package: "example.pending" },
      fileName: "pending.apk",
      size: 1024,
      launch: false,
      contentSha256: "b".repeat(64),
    });
    expect(registry.cancel(pending, grant())).toEqual(
      expect.objectContaining({ state: "canceled" }),
    );

    const dispatched = registry.put({
      grant: grant(),
      href: "/s/apk/resource/dispatched",
      manifest: { package: "example.dispatched" },
      fileName: "dispatched.apk",
      size: 2048,
      launch: false,
      contentSha256: "c".repeat(64),
    });
    registry.begin(dispatched, grant());
    expect(() => registry.cancel(dispatched, grant())).toThrow(
      "cannot cancel a dispatched install",
    );
    expect(registry.list(grant())).toContainEqual(
      expect.objectContaining({ uploadRef: dispatched, state: "installing" }),
    );
  });
});
