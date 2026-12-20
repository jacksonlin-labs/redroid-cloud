import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { VisionMatchQuery, VisionPort } from "@redroid/mcp-tools";
import { describe, expect, it } from "vitest";

import { AutomationContentRegistry, MemoryContentStore } from "./contents.js";
import { withPlatformTemplates } from "./vision-templates.js";

const ownerId = "00000000-0000-4000-8000-0000000000a1";

const recordingVision = () => {
  const queries: VisionMatchQuery[] = [];
  const vision: VisionPort = {
    async match(query) {
      queries.push(query);
      return {
        matched: true,
        score: 0.99,
        x: 1,
        y: 2,
        width: 3,
        height: 4,
        method: query.method ?? "template",
      };
    },
  };
  return { vision, queries };
};

const upload = async (registry: AutomationContentRegistry, bytes: Buffer) =>
  registry.upload({
    ownerUserId: ownerId,
    kind: "file",
    fileName: "icon.png",
    source: Readable.from([bytes]),
  });

describe("platform templates for the vision worker", () => {
  it("sends an uploaded template's bytes along, reading them once", async () => {
    const registry = new AutomationContentRegistry(
      new MemoryContentStore(),
      await mkdtemp(join(tmpdir(), "vision-templates-")),
    );
    const png = Buffer.from("\x89PNG-template");
    const content = await upload(registry, png);
    const { vision, queries } = recordingVision();
    const port = withPlatformTemplates(vision, registry, ownerId);
    const query = {
      screenshotContentId: "11111111-1111-4111-8111-111111111111",
      screenshotPng: Buffer.from("shot"),
      templateContentId: content.id,
    };
    await port.match(query);
    await port.match(query);
    expect(queries.map((q) => q.templatePng?.toString())).toEqual([
      png.toString(),
      png.toString(),
    ]);
    // Not a platform upload: passed through for the worker's own store.
    const other = "22222222-2222-4222-8222-222222222222";
    await port.match({ ...query, templateContentId: other });
    expect(queries[2]?.templatePng).toBeUndefined();
    expect(port.ocr).toBeUndefined();
  });

  it("refuses another user's upload like a missing one", async () => {
    const registry = new AutomationContentRegistry(
      new MemoryContentStore(),
      await mkdtemp(join(tmpdir(), "vision-templates-")),
    );
    const content = await upload(registry, Buffer.from("png"));
    const { vision } = recordingVision();
    const port = withPlatformTemplates(
      vision,
      registry,
      "00000000-0000-4000-8000-0000000000ff",
    );
    await expect(
      port.match({
        screenshotContentId: "11111111-1111-4111-8111-111111111111",
        screenshotPng: Buffer.from("shot"),
        templateContentId: content.id,
      }),
    ).rejects.toThrow();
  });
});
