import { describe, expect, it } from "vitest";
import type { RedroidImage } from "@/features/controller/ported/lib/api";
import { filterVersionRows, mergeVersionRows } from "./redroid-image-library";

const version: RedroidImage = {
  reference: "redroid/redroid:14.0.0-latest",
  digest: `redroid/redroid@sha256:${"a".repeat(64)}`,
  repository: "redroid/redroid",
  tag: "14.0.0-latest",
  architecture: "amd64",
  os: "linux",
  sizeBytes: 1024,
  lastUpdatedAt: "2026-08-10T00:00:00Z",
  inferredAndroidRelease: "14",
  inferredApiLevel: 34,
  downloadStatus: "downloaded",
  alreadyCataloged: true,
  importable: false,
};

describe("Redroid version table", () => {
  it("shows one row per upstream release and nothing else", () => {
    const rows = mergeVersionRows([version]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reference: version.reference,
      androidRelease: "14",
      apiLevel: 34,
      digest: `sha256:${"a".repeat(64)}`,
      version,
    });
  });

  it("filters versions by keyword and download status", () => {
    const notDownloaded = {
      ...version,
      reference: "redroid/redroid:15.0.0-latest",
      tag: "15.0.0-latest",
      inferredAndroidRelease: "15",
      inferredApiLevel: 35,
      downloadStatus: "not_downloaded" as const,
      alreadyCataloged: false,
    };
    const rows = mergeVersionRows([version, notDownloaded]);

    expect(filterVersionRows(rows, "15.0.0", "all")).toHaveLength(1);
    expect(filterVersionRows(rows, "", "downloaded")).toHaveLength(1);
    expect(filterVersionRows(rows, "", "not_downloaded")).toHaveLength(1);
  });
});
