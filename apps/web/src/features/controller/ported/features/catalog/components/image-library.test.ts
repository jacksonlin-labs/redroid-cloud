import { describe, expect, it } from "vitest";
import type {
  ImageCandidate,
  ImageProfile,
} from "@/features/controller/ported/lib/api";
import {
  canClearLibraryImage,
  filterLibraryRows,
  imageVariant,
  mergeLibraryRows,
  versionOf,
} from "./image-library";
import { nextRevision } from "./image-build";

const stockDigest = `sha256:${"a".repeat(64)}`;
const identityDigest = `sha256:${"b".repeat(64)}`;
const gmsDigest = `sha256:${"c".repeat(64)}`;

const stockImage: ImageCandidate = {
  reference: "redroid/redroid:14.0.0-latest",
  digest: `redroid/redroid@${stockDigest}`,
  repository: "redroid/redroid",
  tag: "14.0.0-latest",
  architecture: "amd64",
  os: "linux",
  sizeBytes: 2048,
  inferredAndroidRelease: "14",
  inferredApiLevel: 34,
  alreadyCataloged: false,
  importable: true,
};

const identityImage: ImageCandidate = {
  ...stockImage,
  reference: "redroid-cloud/redroid:14.0.0-identity-r2",
  digest: `redroid-cloud/redroid@${identityDigest}`,
  repository: "redroid-cloud/redroid",
  tag: "14.0.0-identity-r2",
};

const gmsImage: ImageCandidate = {
  ...identityImage,
  reference: "redroid-cloud/redroid:14.0.0-identity-gms-r2",
  digest: `redroid-cloud/redroid@${gmsDigest}`,
  tag: "14.0.0-identity-gms-r2",
  alreadyCataloged: true,
  importable: false,
};

const gmsCatalog: ImageProfile = {
  id: "android-14-identity-gms",
  name: "14.0.0-identity-gms-r2",
  androidRelease: "14",
  apiLevel: 34,
  imageDigest: `redroid-cloud/redroid@${gmsDigest}`,
  architecture: "amd64",
  hasIdentityLayer: true,
  status: "testing",
};

// The candidate endpoint lists every image on the host, and most of them belong
// to services the console does not manage.
const foreignImage: ImageCandidate = {
  ...stockImage,
  reference: "grafana/grafana:13.1.3",
  digest: `grafana/grafana@sha256:${"e".repeat(64)}`,
  repository: "grafana/grafana",
  tag: "13.1.3",
  inferredAndroidRelease: "",
  inferredApiLevel: 0,
};

describe("image library merge", () => {
  it("keeps images of other services out of both libraries", () => {
    const candidates = [stockImage, identityImage, foreignImage];

    expect(
      mergeLibraryRows("stock", candidates, []).map((row) => row.reference),
    ).toEqual([stockImage.reference]);
    expect(
      mergeLibraryRows("self-built", candidates, []).map(
        (row) => row.reference,
      ),
    ).toEqual([identityImage.reference]);
  });

  it("routes stock and self-built images into separate libraries", () => {
    const candidates = [stockImage, identityImage, gmsImage];

    const stock = mergeLibraryRows("stock", candidates, [gmsCatalog]);
    const selfBuilt = mergeLibraryRows("self-built", candidates, [gmsCatalog]);

    expect(stock.map((row) => row.reference)).toEqual([stockImage.reference]);
    expect(selfBuilt.map((row) => row.reference)).toEqual([
      gmsImage.reference,
      identityImage.reference,
    ]);
    // The catalog row pins a redroid-cloud digest, so it belongs to the
    // self-built library and must not leak into the stock one.
    expect(stock[0]!.catalog).toBeUndefined();
  });

  it("joins a local image to its catalog entry by digest only", () => {
    // Same release, same architecture, different image: the identity build must
    // not adopt the GMS build's catalog entry.
    const rows = mergeLibraryRows(
      "self-built",
      [identityImage, gmsImage],
      [gmsCatalog],
    );

    expect(
      rows.find((row) => row.reference === gmsImage.reference)?.catalog,
    ).toBe(gmsCatalog);
    expect(
      rows.find((row) => row.reference === identityImage.reference)?.catalog,
    ).toBeUndefined();
  });

  it("keeps a catalog entry visible after its local image was cleared", () => {
    const rows = mergeLibraryRows("self-built", [], [gmsCatalog]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reference: gmsCatalog.name,
      catalog: gmsCatalog,
      variant: "identity-gms",
    });
    expect(rows[0]!.local).toBeUndefined();
  });

  it("filters by keyword and treats an unimported image as its own status", () => {
    const rows = mergeLibraryRows(
      "self-built",
      [identityImage, gmsImage],
      [gmsCatalog],
    );

    expect(filterLibraryRows(rows, "identity-gms", "all")).toHaveLength(1);
    expect(filterLibraryRows(rows, "", "not_imported")).toHaveLength(1);
    expect(filterLibraryRows(rows, "", "testing")).toHaveLength(1);
    expect(filterLibraryRows(rows, "", "approved")).toHaveLength(0);
  });

  // The button is never disabled - the dialog explains instead - so this is what
  // decides whether that dialog offers the destructive action or the reason.
  it("only offers to clear a local image no catalog entry pins", () => {
    const rows = mergeLibraryRows(
      "self-built",
      [identityImage, gmsImage],
      [gmsCatalog],
    );
    const identity = rows.find(
      (row) => row.reference === identityImage.reference,
    )!;
    const gms = rows.find((row) => row.reference === gmsImage.reference)!;

    expect(canClearLibraryImage(identity)).toBe(true);
    expect(canClearLibraryImage(gms)).toBe(false);
    expect(canClearLibraryImage({ ...identity, local: undefined })).toBe(false);
  });

  it("reads the build variant off the tag", () => {
    expect(imageVariant("redroid/redroid:14.0.0-latest")).toBe("stock");
    expect(imageVariant("redroid-cloud/redroid:14.0.0-identity-r2")).toBe(
      "identity",
    );
    expect(imageVariant("redroid-cloud/redroid:14.0.0-identity-gms-r2")).toBe(
      "identity-gms",
    );
  });
});

describe("build target", () => {
  it("takes the version out of a reDroid tag, 64only variants included", () => {
    expect(versionOf("14.0.0-latest")).toBe("14.0.0");
    expect(versionOf("14.0.0_64only-latest")).toBe("14.0.0");
    expect(versionOf("16.0.0-ubuntu-memfd")).toBe("16.0.0");
  });

  // Reusing a revision overwrites an image somebody may still be running.
  it("suggests one past the highest revision already on the host", () => {
    const tags = [
      "redroid-cloud/redroid:14.0.0-identity-r1",
      "redroid-cloud/redroid:14.0.0-identity-gms-r2",
      "redroid-cloud/redroid:13.0.0-identity-r7",
    ];

    expect(nextRevision("14.0.0", tags)).toBe(3);
    expect(nextRevision("13.0.0", tags)).toBe(8);
    expect(nextRevision("16.0.0", tags)).toBe(1);
  });
});
