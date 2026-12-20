import { describe, expect, it } from "vitest";
import type {
  ImageCandidate,
  ImageProfile,
  Instance,
} from "@/features/controller/ported/lib/api";
import { imageDeleteBlockers } from "./catalog-image-delete-dialog";
import { digestOf, imageReferenceFor } from "./catalog-table";
import { candidateToImageForm } from "../schema";

const digest = `sha256:${"c".repeat(64)}`;

const image: ImageProfile = {
  id: "image-3f0c1a52-0000-4000-8000-000000000000",
  name: "Android 14 指纹+GMS",
  androidRelease: "14",
  apiLevel: 34,
  imageDigest: `redroid-cloud/redroid@${digest}`,
  architecture: "amd64",
  hasIdentityLayer: true,
  status: "approved",
  instanceCount: 2,
};

const instance = {
  id: "ins-live",
  displayName: "在用",
  logicalSerial: "rd-live",
  desiredState: "running",
  observedState: "available",
  healthState: "healthy",
  publicationState: "published",
  publish: false,
  adbPort: 56000,
  dataPath: "/srv/redroid/instances/ins-live/data",
  projectId: 20000,
  imageId: image.id,
  updatedAt: "2026-09-17T00:00:00Z",
} satisfies Instance;

describe("published image delete", () => {
  // A deleted instance still pins the image; the fix for it is a purge, so the
  // dialog has to tell the two kinds apart.
  it("separates live references from deleted records", () => {
    const deleted = {
      ...instance,
      id: "ins-gone",
      desiredState: "deleted",
      observedState: "deleted",
    } satisfies Instance;
    const other = { ...instance, id: "ins-other", imageId: "image-other" };
    const blockers = imageDeleteBlockers(image, [instance, deleted, other]);
    expect(blockers.live.map((item) => item.id)).toEqual(["ins-live"]);
    expect(blockers.deleted.map((item) => item.id)).toEqual(["ins-gone"]);
  });

  it("names a published image by the tag that carries its digest", () => {
    const references = new Map([
      [digest, "redroid-cloud/redroid:14.0.0-identity-gms-r3"],
    ]);
    expect(imageReferenceFor(image, references)).toBe(
      "redroid-cloud/redroid:14.0.0-identity-gms-r3",
    );
    expect(imageReferenceFor(image, new Map())).toBeUndefined();
    expect(digestOf(`redroid/redroid@${digest}`)).toBe(digest);
    expect(digestOf(digest)).toBe(digest);
  });

  // Two imports of the same Android release used to both default to
  // "Android 14"; the tag is what tells them apart.
  it("imports a local image under its tag, with no preset id", () => {
    const candidate = {
      reference: "redroid-cloud/redroid:14.0.0-identity-gms-r3",
      digest: `redroid-cloud/redroid@${digest}`,
      repository: "redroid-cloud/redroid",
      tag: "14.0.0-identity-gms-r3",
      architecture: "amd64",
      os: "linux",
      sizeBytes: 1,
      inferredAndroidRelease: "14",
      inferredApiLevel: 34,
      alreadyCataloged: false,
      importable: true,
    } satisfies ImageCandidate;
    const form = candidateToImageForm(candidate);
    expect(form.id).toBe("");
    expect(form.name).toBe(candidate.reference);
    expect(form.hasIdentityLayer).toBe(true);
    expect(
      candidateToImageForm({
        ...candidate,
        reference: "redroid/redroid:14.0.0-latest",
      }).hasIdentityLayer,
    ).toBe(false);
  });
});
