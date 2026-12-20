import { describe, expect, it } from "vitest";

import { fitRemoteCaptureSize } from "./remote-screen.js";

describe("remote screen capture sizing", () => {
  it("never asks the device to upscale beyond the native display", () => {
    expect(fitRemoteCaptureSize(1800, 2500, 720, 1280)).toEqual({
      width: 720,
      height: 1280,
    });
  });

  it("preserves the native aspect ratio while fitting a smaller container", () => {
    expect(fitRemoteCaptureSize(500, 700, 720, 1280)).toEqual({
      width: 394,
      height: 700,
    });
  });

  it("keeps the screen.configure protocol minimum", () => {
    expect(fitRemoteCaptureSize(1, 1, 720, 1280)).toEqual({
      width: 64,
      height: 114,
    });
  });
});
