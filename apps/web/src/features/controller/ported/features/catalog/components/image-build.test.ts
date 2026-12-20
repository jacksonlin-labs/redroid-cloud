import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import { gappsNote, gmsPayloadFor, majorOf, nextRevision } from "./image-build";
import type { GmsPayloadMatrix } from "../api";

const matrix: GmsPayloadMatrix = {
  architectures: {
    x86_64: [
      { androidRelease: "12", version: "12.1.0", pinned: false },
      { androidRelease: "13", version: "13.0.0", pinned: true },
    ],
    "arm64-v8a": [
      { androidRelease: "13", version: "13.0.0", pinned: true },
      { androidRelease: "16", version: "16.0.0", pinned: true },
    ],
  },
  newest: { x86_64: "13.0.0", "arm64-v8a": "16.0.0" },
};

describe("GApps payload for a build", () => {
  it("uses the payload published for that Android release", () => {
    expect(gmsPayloadFor(matrix, "x86_64", "13.0.0")).toEqual({
      kind: "match",
      version: "13.0.0",
    });
    expect(gmsPayloadFor(matrix, "arm64-v8a", "16.0.0")).toEqual({
      kind: "match",
      version: "16.0.0",
    });
  });

  // MindTheGapps stopped publishing x86_64 after 13.0.0, so on this arch most
  // releases have nothing of their own - that is the upstream's shape, not a
  // gap in the table.
  it("offers the newest payload as an explicit substitute, not a default", () => {
    expect(gmsPayloadFor(matrix, "x86_64", "16.0.0")).toEqual({
      kind: "substitute",
      version: "13.0.0",
    });
  });

  // arm64 carries a payload per release, so the same Android 16 build that
  // needs consent on x86_64 is an exact match here.
  it("reads the two architectures independently", () => {
    expect(gmsPayloadFor(matrix, "arm64-v8a", "16.0.0").kind).toBe("match");
    expect(gmsPayloadFor(matrix, "x86_64", "16.0.0").kind).toBe("substitute");
  });

  // An entry nobody has hashed cannot be built with, and saying "substitute"
  // would send the operator to the wrong explanation.
  it("separates an unpinned payload from a missing one", () => {
    expect(gmsPayloadFor(matrix, "x86_64", "12.1.0")).toEqual({
      kind: "unpinned",
      version: "12.1.0",
    });
    expect(gmsPayloadFor(matrix, "arm64-v8a", "9.0.0").kind).toBe("substitute");
    expect(gmsPayloadFor(undefined, "x86_64", "13.0.0").kind).toBe("loading");
  });

  // Only the Controller can see whether an image carries libndk_translation.so,
  // so its resolution wins over what the matrix alone would say.
  it("uses the arm64 payload when the Controller found translation", () => {
    const resolved: GmsPayloadMatrix = {
      ...matrix,
      resolution: {
        base: "redroid/redroid@sha256:14",
        architecture: "x86_64",
        androidRelease: "14",
        translation: true,
        kind: "translated",
        version: "14.0.0",
        payloadArchitecture: "arm64-v8a",
      },
    };
    expect(gmsPayloadFor(resolved, "x86_64", "14.0.0")).toEqual({
      kind: "translated",
      version: "14.0.0",
    });
  });

  it("keeps the substitute rule on an image without translation", () => {
    const resolved: GmsPayloadMatrix = {
      ...matrix,
      resolution: {
        base: "redroid/redroid@sha256:16",
        architecture: "x86_64",
        androidRelease: "16",
        translation: false,
        kind: "substitute",
        version: "13.0.0",
        payloadArchitecture: "x86_64",
      },
    };
    expect(gmsPayloadFor(resolved, "x86_64", "16.0.0")).toEqual({
      kind: "substitute",
      version: "13.0.0",
      translation: false,
    });
  });

  // A resolution for another release (a stale cache entry) must not be read
  // as the answer for this one.
  it("ignores a resolution for a different release", () => {
    const resolved: GmsPayloadMatrix = {
      ...matrix,
      resolution: {
        base: "redroid/redroid@sha256:14",
        architecture: "x86_64",
        androidRelease: "14",
        kind: "translated",
        version: "14.0.0",
      },
    };
    expect(gmsPayloadFor(resolved, "x86_64", "13.0.0").kind).toBe("match");
  });

  it("says which payload a built GMS image carries", () => {
    const product = {
      catalogId: "android-14-identity-gms",
      tag: "redroid-cloud/redroid:14.0.0-identity-gms-r5",
      digest: "sha256:x",
      hasGms: true,
      published: true,
      gappsVersion: "14.0.0",
      gappsMatched: true,
    };
    expect(gappsNote({ ...product, gappsTranslated: true })).toBe(
      i18n.t("catalog.build.translatedNote", { version: "14.0.0" }),
    );
    expect(gappsNote(product)).toBe("");
    expect(
      gappsNote({ ...product, gappsVersion: "13.0.0", gappsMatched: false }),
    ).toBe(i18n.t("catalog.build.mismatchNote", { version: "13.0.0" }));
    expect(gappsNote({ ...product, hasGms: false })).toBe("");
  });

  it("reads the Android major out of a reDroid version", () => {
    expect(majorOf("13.0.0")).toBe("13");
    expect(majorOf("16")).toBe("16");
  });

  it("still suggests the next free revision", () => {
    expect(
      nextRevision("13.0.0", ["redroid-cloud/redroid:13.0.0-identity-r4"]),
    ).toBe(5);
  });
});
