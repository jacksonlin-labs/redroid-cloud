import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { apkPackageName, packageFromBinaryXml } from "./apk-manifest.js";

const fixture = (name: string) =>
  new URL(`../fixtures/apk/${name}`, import.meta.url).pathname;
let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
const write = (name: string, bytes: Buffer) => {
  dir ||= mkdtempSync(path.join(tmpdir(), "sr-t11-"));
  const target = path.join(dir, name);
  writeFileSync(target, bytes);
  return target;
};

/** A one-entry ZIP (构造) holding `name` with `data`, stored or deflated. */
const zip = (
  name: string,
  data: Buffer,
  options: { deflate?: boolean; flags?: number; zip64?: boolean } = {},
) => {
  const body = options.deflate ? deflateRawSync(data) : data;
  const nameBytes = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(options.flags ?? 0, 6);
  local.writeUInt16LE(options.deflate ? 8 : 0, 8);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(options.flags ?? 0, 8);
  central.writeUInt16LE(options.deflate ? 8 : 0, 10);
  central.writeUInt32LE(options.zip64 ? 0xffffffff : body.length, 20);
  central.writeUInt32LE(options.zip64 ? 0xffffffff : data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  const directoryOffset = local.length + nameBytes.length + body.length;
  const directory = Buffer.concat([central, nameBytes]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(directoryOffset, 16);
  return Buffer.concat([local, nameBytes, body, directory, eocd]);
};

/** The real binary manifest from the aapt2-built fixture. */
const manifestXml = () => {
  const apk = readFileSync(fixture("manifest-stored.apk"));
  const start = apk.indexOf(Buffer.from([0x03, 0x00, 0x08, 0x00]));
  return apk.subarray(start, start + 1200);
};

describe("apkPackageName on aapt2-built APKs", () => {
  it.each(["manifest-deflate.apk", "manifest-stored.apk"])(
    "reads the package from %s",
    async (name) => {
      await expect(apkPackageName(fixture(name))).resolves.toBe(
        "cloud.redroid.fixture",
      );
    },
  );

  it("reads a manifest-only ZIP repacked around the same binary XML", async () => {
    const xml = manifestXml();
    await expect(
      apkPackageName(
        write(
          "repacked.apk",
          zip("AndroidManifest.xml", xml, { deflate: true }),
        ),
      ),
    ).resolves.toBe("cloud.redroid.fixture");
  });
});

describe("apkPackageName refuses what it cannot trust (构造)", () => {
  it("rejects a file that is not a ZIP", async () => {
    await expect(
      apkPackageName(write("text.apk", Buffer.from("not an apk".repeat(10)))),
    ).rejects.toMatchObject({ reason: "APK 文件无效或已损坏" });
  });

  it("rejects a truncated APK", async () => {
    const apk = readFileSync(fixture("manifest-deflate.apk"));
    await expect(
      apkPackageName(write("cut.apk", apk.subarray(0, apk.length - 30))),
    ).rejects.toMatchObject({ code: "STF_COMMAND_FAILED" });
  });

  it("rejects ZIP64 and encrypted entries", async () => {
    await expect(
      apkPackageName(
        write(
          "z64.apk",
          zip("AndroidManifest.xml", manifestXml(), { zip64: true }),
        ),
      ),
    ).rejects.toThrow(/ZIP64/);
    await expect(
      apkPackageName(
        write(
          "enc.apk",
          zip("AndroidManifest.xml", manifestXml(), { flags: 1 }),
        ),
      ),
    ).rejects.toThrow(/encrypted/);
  });

  it("rejects an APK without AndroidManifest.xml", async () => {
    await expect(
      apkPackageName(
        write("none.apk", zip("classes.dex", Buffer.from("dex\n035"))),
      ),
    ).rejects.toThrow(/no AndroidManifest/);
  });

  it("rejects a manifest that is text XML, truncated, or names no valid package", () => {
    expect(() =>
      packageFromBinaryXml(Buffer.from("<manifest package='x.y'/>")),
    ).toThrow(/not binary XML/);
    expect(() =>
      packageFromBinaryXml(manifestXml().subarray(0, 300)),
    ).toThrow();
    const xml = Buffer.from(manifestXml());
    // aapt2 writes the manifest's string pool in UTF-16, so the same-length
    // replacement keeps every offset valid.
    const at = xml.indexOf(Buffer.from("cloud.redroid.fixture", "utf16le"));
    expect(at).toBeGreaterThan(0);
    xml.write("cloud;redroid.fixture", at, "utf16le");
    expect(() => packageFromBinaryXml(xml)).toThrow(/not a package name/);
  });
});
