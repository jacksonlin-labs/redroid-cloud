import { describe, expect, it } from "vitest";
import { createInstanceSchema } from "./schema";

describe("create instance schema", () => {
  it("defaults to manual lifecycle without automatic reclaim", () => {
    expect(
      createInstanceSchema.parse({
        displayName: "Android 14-Pixel 10 Pro",
        imageId: "android-14",
        resourceProfileId: "standard",
        proxyProfileId: "",
        publish: true,
        automaticReclaim: false,
        ttlSeconds: 7200,
      }),
    ).toEqual({
      displayName: "Android 14-Pixel 10 Pro",
      imageId: "android-14",
      resourceProfileId: "standard",
      proxyProfileId: undefined,
      publish: true,
      automaticReclaim: false,
      ttlSeconds: undefined,
    });
  });

  it("keeps the TTL only when automatic reclaim is enabled", () => {
    expect(
      createInstanceSchema.parse({
        displayName: "Android 14-Pixel 10 Pro",
        imageId: "android-14",
        resourceProfileId: "standard",
        proxyProfileId: "",
        publish: true,
        automaticReclaim: true,
        ttlSeconds: 7200,
      }).ttlSeconds,
    ).toBe(7200);
  });

  it("requires an editable instance name", () => {
    expect(() =>
      createInstanceSchema.parse({
        displayName: "  ",
        imageId: "android-14",
        resourceProfileId: "standard",
        proxyProfileId: "",
        publish: true,
        automaticReclaim: false,
      }),
    ).toThrow();
  });
});
