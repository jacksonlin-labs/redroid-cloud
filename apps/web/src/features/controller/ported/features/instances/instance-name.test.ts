import { describe, expect, it } from "vitest";
import { defaultInstanceName } from "./instance-name";

describe("default instance name", () => {
  it("combines the selected image name and model name", () => {
    expect(
      defaultInstanceName(
        { id: "android-14", name: "Android 14镜像" },
        { id: "pixel-10-pro", name: "Pixel 10 Pro" },
      ),
    ).toBe("Android 14镜像-Pixel 10 Pro");
  });

  it("falls back to stable catalog IDs and stays within 80 characters", () => {
    const value = defaultInstanceName(
      { id: "android-14", name: "A".repeat(70) },
      { id: "pixel-10-pro", name: "B".repeat(70) },
    );
    expect(Array.from(value)).toHaveLength(80);
  });
});
