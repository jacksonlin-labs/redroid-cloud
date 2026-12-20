import { describe, expect, it } from "vitest";

import {
  FILE_BROWSER_ROOT,
  fileBrowserRootLabel,
  filePathSegments,
  normalizeFilePath,
} from "./file-browser-path.js";

describe("normalizeFilePath", () => {
  it("keeps a canonical path untouched", () => {
    expect(normalizeFilePath(`${FILE_BROWSER_ROOT}/Download`)).toBe(
      "/storage/emulated/0/Download",
    );
  });

  it("cleans up what a paste usually carries", () => {
    expect(normalizeFilePath(`  ${FILE_BROWSER_ROOT}//Download/./sub/  `)).toBe(
      "/storage/emulated/0/Download/sub",
    );
  });

  it("treats a relative path as relative to the root", () => {
    expect(normalizeFilePath("Download/logs")).toBe(
      "/storage/emulated/0/Download/logs",
    );
  });

  it("resolves .. inside the root and rejects it above the root", () => {
    expect(normalizeFilePath(`${FILE_BROWSER_ROOT}/Download/..`)).toBe(
      FILE_BROWSER_ROOT,
    );
    expect(normalizeFilePath(`${FILE_BROWSER_ROOT}/../../data`)).toBeNull();
  });

  it("rejects paths outside the allowed root", () => {
    expect(normalizeFilePath("/data/local/tmp")).toBeNull();
    expect(normalizeFilePath("/storage/emulated/0evil")).toBeNull();
  });

  it("rejects control characters that would break the bridge command", () => {
    expect(normalizeFilePath(`${FILE_BROWSER_ROOT}/a\nb`)).toBeNull();
  });

  it("falls back to the root for an empty box", () => {
    expect(normalizeFilePath("   ")).toBe(FILE_BROWSER_ROOT);
  });
});

describe("filePathSegments", () => {
  it("names the root volume instead of repeating its mount point", () => {
    expect(filePathSegments(FILE_BROWSER_ROOT)).toEqual([
      { label: fileBrowserRootLabel(), path: FILE_BROWSER_ROOT },
    ]);
  });

  it("gives every ancestor the path it jumps to", () => {
    expect(filePathSegments(`${FILE_BROWSER_ROOT}/Android/data`)).toEqual([
      { label: fileBrowserRootLabel(), path: "/storage/emulated/0" },
      { label: "Android", path: "/storage/emulated/0/Android" },
      { label: "data", path: "/storage/emulated/0/Android/data" },
    ]);
  });
});
