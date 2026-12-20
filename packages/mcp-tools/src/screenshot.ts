import { deflateSync, inflateSync } from "node:zlib";

/**
 * Screenshots are the easiest way to blow an agent's context: a phone screen is
 * several megabytes of PNG, and three of them end a conversation. So the raw
 * capture is decoded, downscaled and re-encoded here before it is ever handed
 * back.
 *
 * This is done without an image dependency on purpose. `adb exec-out screencap`
 * (no `-p`) returns uncompressed RGBA with a small header, which needs no PNG
 * decoder at all, and Node's own zlib is enough to write one back out. Adding a
 * native image library to encode a rectangle of pixels would be a large
 * dependency for a small job.
 */

export interface RawCapture {
  width: number;
  height: number;
  /** RGBA, four bytes per pixel, row-major. */
  pixels: Buffer;
}

export interface Screenshot {
  png: Buffer;
  /** The size the agent must use to compute tap coordinates. */
  deviceWidth: number;
  deviceHeight: number;
  /** The size of the image actually returned. */
  imageWidth: number;
  imageHeight: number;
  scale: number;
}

/** Longest edge of the returned image. A tap target stays findable at this size. */
export const DEFAULT_MAX_EDGE = 1024;

/**
 * `screencap` writes width, height and format as little-endian uint32, followed
 * by the pixels. Android 10 added a fourth header field, so both header widths
 * are in the field and the right one is the one whose remainder is exactly the
 * pixel data.
 */
export function decodeScreencap(raw: Buffer): RawCapture {
  if (raw.length < 16) throw new Error("screencap output is too short");
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const format = raw.readUInt32LE(8);
  if (width <= 0 || height <= 0 || width > 20000 || height > 20000)
    throw new Error(
      `screencap reported an implausible size ${width}x${height}`,
    );
  // 1 is RGBA_8888. Anything else would need a different stride and is not
  // something a phone screen capture produces.
  if (format !== 1)
    throw new Error(`unsupported screencap pixel format ${format}`);
  const expected = width * height * 4;
  for (const headerBytes of [12, 16]) {
    if (raw.length - headerBytes === expected)
      return {
        width,
        height,
        pixels: raw.subarray(headerBytes, headerBytes + expected),
      };
  }
  throw new Error(
    `screencap payload is ${raw.length} bytes, which matches neither header width for ${width}x${height}`,
  );
}

/**
 * Nearest-neighbour downscale. Bilinear would look better and cost more; for a
 * UI screenshot an agent reads for layout and text position, neither matters
 * enough to justify the extra work.
 */
export function downscale(capture: RawCapture, maxEdge: number): RawCapture {
  const longest = Math.max(capture.width, capture.height);
  if (longest <= maxEdge) return capture;
  const scale = maxEdge / longest;
  const width = Math.max(1, Math.round(capture.width * scale));
  const height = Math.max(1, Math.round(capture.height * scale));
  const pixels = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sourceRow = Math.min(
      capture.height - 1,
      Math.floor((y * capture.height) / height),
    );
    for (let x = 0; x < width; x += 1) {
      const sourceColumn = Math.min(
        capture.width - 1,
        Math.floor((x * capture.width) / width),
      );
      capture.pixels.copy(
        pixels,
        (y * width + x) * 4,
        (sourceRow * capture.width + sourceColumn) * 4,
        (sourceRow * capture.width + sourceColumn) * 4 + 4,
      );
    }
  }
  return { width, height, pixels };
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = -1;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/**
 * Encodes as 8-bit RGB rather than RGBA: a screen capture is fully opaque, so
 * the alpha channel is a quarter of the bytes carrying no information.
 */
export function encodePNG(capture: RawCapture): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(capture.width, 0);
  header.writeUInt32BE(capture.height, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(2, 9); // colour type 2: truecolour, no alpha
  header.writeUInt8(0, 10); // deflate
  header.writeUInt8(0, 11); // adaptive filtering
  header.writeUInt8(0, 12); // no interlace

  const stride = capture.width * 3;
  const scanlines = Buffer.allocUnsafe((stride + 1) * capture.height);
  for (let y = 0; y < capture.height; y += 1) {
    const target = y * (stride + 1);
    scanlines.writeUInt8(0, target); // filter type 0: none
    for (let x = 0; x < capture.width; x += 1) {
      const source = (y * capture.width + x) * 4;
      const destination = target + 1 + x * 3;
      scanlines[destination] = capture.pixels[source]!;
      scanlines[destination + 1] = capture.pixels[source + 1]!;
      scanlines[destination + 2] = capture.pixels[source + 2]!;
    }
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function renderScreenshot(
  raw: Buffer,
  maxEdge: number = DEFAULT_MAX_EDGE,
): Screenshot {
  const capture = decodeScreencap(raw);
  const scaled = downscale(capture, maxEdge);
  return {
    png: encodePNG(scaled),
    deviceWidth: capture.width,
    deviceHeight: capture.height,
    imageWidth: scaled.width,
    imageHeight: scaled.height,
    scale: scaled.width / capture.width,
  };
}

const PNG_IHDR_OFFSET = 16;

/**
 * Reads width and height from a PNG IHDR without decoding pixels. Used when
 * the original must be stored as PNG (bridge content channel) but the agent
 * still needs the device's real pixel size.
 */
export function pngDimensions(png: Buffer): { width: number; height: number } {
  if (
    png.length < PNG_IHDR_OFFSET + 8 ||
    !png.subarray(0, 8).equals(PNG_SIGNATURE)
  )
    throw new Error("screenshot is not a PNG");
  if (png.subarray(12, 16).toString("ascii") !== "IHDR")
    throw new Error("PNG missing IHDR");
  const width = png.readUInt32BE(PNG_IHDR_OFFSET);
  const height = png.readUInt32BE(PNG_IHDR_OFFSET + 4);
  if (width <= 0 || height <= 0 || width > 20000 || height > 20000)
    throw new Error(`PNG reported an implausible size ${width}x${height}`);
  return { width, height };
}

function paethPredictor(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  if (toUp <= toUpLeft) return up;
  return upLeft;
}

/**
 * Decodes the 8-bit RGB/RGBA PNGs `screencap -p` and `encodePNG` write, so a
 * capture that arrived as PNG can still be downscaled with the same path as
 * raw screencap.
 */
export function decodePNG(png: Buffer): RawCapture {
  const { width, height } = pngDimensions(png);
  const bitDepth = png.readUInt8(PNG_IHDR_OFFSET + 8);
  const colorType = png.readUInt8(PNG_IHDR_OFFSET + 9);
  const compression = png.readUInt8(PNG_IHDR_OFFSET + 10);
  const filterMethod = png.readUInt8(PNG_IHDR_OFFSET + 11);
  const interlace = png.readUInt8(PNG_IHDR_OFFSET + 12);
  if (
    bitDepth !== 8 ||
    compression !== 0 ||
    filterMethod !== 0 ||
    interlace !== 0
  )
    throw new Error("unsupported PNG encoding");
  if (colorType !== 2 && colorType !== 6)
    throw new Error(`unsupported PNG colour type ${colorType}`);
  const channels = colorType === 6 ? 4 : 3;
  const idat: Buffer[] = [];
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    if (offset + 12 + length > png.length)
      throw new Error("truncated PNG chunk");
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const body = png.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = png.readUInt32BE(offset + 8 + length);
    const actualCrc = crc32(png.subarray(offset + 4, offset + 8 + length));
    if (expectedCrc !== actualCrc) throw new Error("PNG chunk CRC mismatch");
    if (type === "IDAT") idat.push(body);
    if (type === "IEND") break;
    offset += 12 + length;
  }
  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const expected = (stride + 1) * height;
  if (inflated.length !== expected)
    throw new Error(
      `PNG payload is ${inflated.length} bytes, expected ${expected} for ${width}x${height}`,
    );
  const prior = Buffer.alloc(stride);
  const current = Buffer.alloc(stride);
  const pixels = Buffer.allocUnsafe(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[row * (stride + 1)]!;
    const source = inflated.subarray(
      row * (stride + 1) + 1,
      row * (stride + 1) + 1 + stride,
    );
    for (let column = 0; column < stride; column += 1) {
      const left = column >= channels ? current[column - channels]! : 0;
      const up = prior[column]!;
      const upLeft = column >= channels ? prior[column - channels]! : 0;
      const sample = source[column]!;
      let reconstructed = sample;
      if (filter === 1) reconstructed = (sample + left) & 0xff;
      else if (filter === 2) reconstructed = (sample + up) & 0xff;
      else if (filter === 3)
        reconstructed = (sample + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4)
        reconstructed = (sample + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filter !== 0)
        throw new Error(`unsupported PNG filter ${filter}`);
      current[column] = reconstructed;
    }
    for (let x = 0; x < width; x += 1) {
      const from = x * channels;
      const to = (row * width + x) * 4;
      pixels[to] = current[from]!;
      pixels[to + 1] = current[from + 1]!;
      pixels[to + 2] = current[from + 2]!;
      pixels[to + 3] = channels === 4 ? current[from + 3]! : 255;
    }
    current.copy(prior);
  }
  return { width, height, pixels };
}

export function renderPngScreenshot(
  png: Buffer,
  maxEdge: number = DEFAULT_MAX_EDGE,
): Screenshot {
  const capture = decodePNG(png);
  const scaled = downscale(capture, maxEdge);
  return {
    png: encodePNG(scaled),
    deviceWidth: capture.width,
    deviceHeight: capture.height,
    imageWidth: scaled.width,
    imageHeight: scaled.height,
    scale: scaled.width / capture.width,
  };
}
