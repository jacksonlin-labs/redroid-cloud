import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  decodePNG,
  decodeScreencap,
  downscale,
  encodePNG,
  pngDimensions,
  renderPngScreenshot,
  renderScreenshot,
} from "./screenshot.js";

/** Builds what `adb exec-out screencap` writes, for either header width. */
function screencap(width: number, height: number, headerBytes: 12 | 16) {
  const header = Buffer.alloc(headerBytes);
  header.writeUInt32LE(width, 0);
  header.writeUInt32LE(height, 4);
  header.writeUInt32LE(1, 8); // RGBA_8888
  const pixels = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels[index * 4] = index % 256;
    pixels[index * 4 + 1] = (index * 3) % 256;
    pixels[index * 4 + 2] = (index * 7) % 256;
    pixels[index * 4 + 3] = 255;
  }
  return Buffer.concat([header, pixels]);
}

describe("screencap decoding", () => {
  // Android 10 added a fourth header field. Both widths are in the field, and
  // the right one is whichever leaves exactly the pixel data behind.
  it.each([12, 16] as const)(
    "reads a capture with a %i-byte header",
    (headerBytes) => {
      const capture = decodeScreencap(screencap(9, 4, headerBytes));
      expect(capture.width).toBe(9);
      expect(capture.height).toBe(4);
      expect(capture.pixels).toHaveLength(9 * 4 * 4);
    },
  );

  it("refuses a payload that matches neither header width", () => {
    const broken = screencap(4, 4, 12).subarray(0, 40);
    expect(() => decodeScreencap(broken)).toThrow(/matches neither/);
  });

  it("refuses a pixel format it cannot stride", () => {
    const raw = screencap(4, 4, 12);
    raw.writeUInt32LE(5, 8);
    expect(() => decodeScreencap(raw)).toThrow(/unsupported/);
  });
});

describe("downscaling", () => {
  it("leaves an already-small capture untouched", () => {
    const capture = decodeScreencap(screencap(100, 200, 12));
    expect(downscale(capture, 1024)).toBe(capture);
  });

  it("fits the longest edge and keeps the aspect ratio", () => {
    const capture = decodeScreencap(screencap(1080, 2400, 16));
    const scaled = downscale(capture, 1024);
    expect(scaled.height).toBe(1024);
    expect(scaled.width).toBe(Math.round((1080 * 1024) / 2400));
    expect(scaled.pixels).toHaveLength(scaled.width * scaled.height * 4);
  });
});

describe("PNG encoding", () => {
  it("writes a structurally valid truecolour PNG", () => {
    const capture = decodeScreencap(screencap(6, 3, 12));
    const png = encodePNG(capture);

    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(6);
    expect(png.readUInt32BE(20)).toBe(3);
    expect(png.readUInt8(24)).toBe(8); // bit depth
    expect(png.readUInt8(25)).toBe(2); // truecolour, no alpha
    expect(png.subarray(png.length - 8, png.length - 4).toString("ascii")).toBe(
      "IEND",
    );

    // The IDAT payload has to inflate back to one filter byte plus three bytes
    // per pixel for every row, or no decoder will read it.
    const idatStart = png.indexOf(Buffer.from("IDAT", "ascii"));
    const idatLength = png.readUInt32BE(idatStart - 4);
    const inflated = inflateSync(
      png.subarray(idatStart + 4, idatStart + 4 + idatLength),
    );
    expect(inflated).toHaveLength((6 * 3 + 1) * 3);
    expect(inflated[0]).toBe(0); // filter type "none"
    // First pixel's RGB survives the alpha drop.
    expect([inflated[1], inflated[2], inflated[3]]).toEqual([0, 0, 0]);
    expect([inflated[4], inflated[5], inflated[6]]).toEqual([1, 3, 7]);
  });
});

describe("renderScreenshot", () => {
  // The agent computes tap coordinates from the device size, not the image
  // size, so the device size has to survive the downscale.
  it("reports the real device size alongside the shrunken image", () => {
    const shot = renderScreenshot(screencap(1080, 2400, 16), 512);
    expect(shot.deviceWidth).toBe(1080);
    expect(shot.deviceHeight).toBe(2400);
    expect(shot.imageHeight).toBe(512);
    // Width and height round independently, so scale is the width-axis ratio
    // and only approximates the height one. Nothing computes coordinates from
    // it - that is what deviceWidth/deviceHeight are for.
    expect(shot.scale).toBeCloseTo(512 / 2400, 3);
  });

  it("keeps a phone-sized screenshot small enough to hand to a model", () => {
    const shot = renderScreenshot(screencap(1080, 2400, 16));
    expect(shot.png.byteLength).toBeLessThan(1_500_000);
  });
});

describe("PNG round-trip for the HTTP capture path", () => {
  it("reads the size encodePNG wrote", () => {
    const png = encodePNG(decodeScreencap(screencap(12, 8, 12)));
    expect(pngDimensions(png)).toEqual({ width: 12, height: 8 });
  });

  it("decodes encodePNG output back to the same RGB", () => {
    const original = decodeScreencap(screencap(6, 3, 12));
    const recovered = decodePNG(encodePNG(original));
    expect(recovered.width).toBe(6);
    expect(recovered.height).toBe(3);
    for (let index = 0; index < 6 * 3; index += 1) {
      expect(recovered.pixels.subarray(index * 4, index * 4 + 3)).toEqual(
        original.pixels.subarray(index * 4, index * 4 + 3),
      );
    }
  });

  it("downscales a PNG capture and still reports the device size", () => {
    const png = encodePNG(decodeScreencap(screencap(1080, 2400, 16)));
    const shot = renderPngScreenshot(png, 512);
    expect(shot.deviceWidth).toBe(1080);
    expect(shot.deviceHeight).toBe(2400);
    expect(shot.imageHeight).toBe(512);
    expect(shot.png.byteLength).toBeLessThan(1_500_000);
  });
});
