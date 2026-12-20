/**
 * Reads `manifest@package` out of an APK without a dependency (01 §5.9, D9):
 * the ZIP end-of-central-directory record, the central directory entry of
 * `AndroidManifest.xml`, its local header and data (stored or deflated), then
 * Android binary XML just far enough to see the string pool and the first
 * start element. ZIP64, encryption and anything malformed are refused.
 */

import { open } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_BYTES = 22;
const MAX_COMMENT = 0xffff;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

const RES_STRING_POOL = 0x0001;
const RES_XML = 0x0003;
const RES_XML_START_ELEMENT = 0x0102;
const UTF8_FLAG = 0x100;

const invalid = (message: string) =>
  Object.assign(new Error(message), {
    code: "STF_COMMAND_FAILED",
    reason: "APK 文件无效或已损坏",
  });

type Reader = (position: number, length: number) => Promise<Buffer>;

const findEndOfCentralDirectory = async (read: Reader, size: number) => {
  const span = Math.min(size, EOCD_BYTES + MAX_COMMENT);
  const tail = await read(size - span, span);
  for (let offset = tail.length - EOCD_BYTES; offset >= 0; offset -= 1) {
    if (tail.readUInt32LE(offset) !== EOCD_SIGNATURE) continue;
    const commentLength = tail.readUInt16LE(offset + 20);
    if (offset + EOCD_BYTES + commentLength !== tail.length) continue;
    const entries = tail.readUInt16LE(offset + 10);
    const directorySize = tail.readUInt32LE(offset + 12);
    const directoryOffset = tail.readUInt32LE(offset + 16);
    if (
      entries === 0xffff ||
      directorySize === 0xffffffff ||
      directoryOffset === 0xffffffff
    )
      throw invalid("ZIP64 APK");
    if (directoryOffset + directorySize > size - span + offset)
      throw invalid("central directory out of range");
    return { entries, directorySize, directoryOffset };
  }
  throw invalid("no ZIP end-of-central-directory record");
};

/** The raw (still compressed) bytes and method of AndroidManifest.xml. */
const readManifestEntry = async (read: Reader, size: number) => {
  const eocd = await findEndOfCentralDirectory(read, size);
  const directory = await read(eocd.directoryOffset, eocd.directorySize);
  let offset = 0;
  for (let index = 0; index < eocd.entries; index += 1) {
    if (
      offset + 46 > directory.length ||
      directory.readUInt32LE(offset) !== CENTRAL_SIGNATURE
    )
      throw invalid("central directory corrupt");
    const flags = directory.readUInt16LE(offset + 8);
    const method = directory.readUInt16LE(offset + 10);
    const compressedSize = directory.readUInt32LE(offset + 20);
    const uncompressedSize = directory.readUInt32LE(offset + 24);
    const nameLength = directory.readUInt16LE(offset + 28);
    const extraLength = directory.readUInt16LE(offset + 30);
    const commentLength = directory.readUInt16LE(offset + 32);
    const localOffset = directory.readUInt32LE(offset + 42);
    const name = directory
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if (name !== "AndroidManifest.xml") continue;
    if (flags & 0x1) throw invalid("encrypted APK entry");
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    )
      throw invalid("ZIP64 APK entry");
    if (uncompressedSize > MAX_MANIFEST_BYTES)
      throw invalid("manifest too large");
    const local = await read(localOffset, 30);
    if (local.readUInt32LE(0) !== LOCAL_SIGNATURE)
      throw invalid("local header corrupt");
    const dataOffset =
      localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    if (dataOffset + compressedSize > size) throw invalid("entry out of range");
    return {
      method,
      data: await read(dataOffset, compressedSize),
      uncompressedSize,
    };
  }
  throw invalid("APK has no AndroidManifest.xml");
};

const inflate = (entry: {
  method: number;
  data: Buffer;
  uncompressedSize: number;
}) => {
  if (entry.method === 0) return entry.data;
  if (entry.method !== 8) throw invalid(`compression method ${entry.method}`);
  try {
    return inflateRawSync(entry.data, { maxOutputLength: MAX_MANIFEST_BYTES });
  } catch {
    throw invalid("manifest does not inflate");
  }
};

/** Decodes the string pool chunk starting at `offset`. */
const readStringPool = (xml: Buffer, offset: number): string[] => {
  const headerSize = xml.readUInt16LE(offset + 2);
  const chunkSize = xml.readUInt32LE(offset + 4);
  const count = xml.readUInt32LE(offset + 8);
  const flags = xml.readUInt32LE(offset + 16);
  const stringsStart = xml.readUInt32LE(offset + 20);
  if (offset + chunkSize > xml.length || count > 1_000_000)
    throw invalid("string pool corrupt");
  const utf8 = (flags & UTF8_FLAG) !== 0;
  const strings: string[] = [];
  for (let index = 0; index < count; index += 1) {
    let at =
      offset + stringsStart + xml.readUInt32LE(offset + headerSize + index * 4);
    if (at >= offset + chunkSize) throw invalid("string offset out of range");
    if (utf8) {
      // UTF-16 length (skipped), then the UTF-8 byte length; each is one byte
      // or two with the high bit set on the first.
      at += xml[at]! & 0x80 ? 2 : 1;
      let length = xml[at]!;
      if (length & 0x80) {
        length = ((length & 0x7f) << 8) | xml[at + 1]!;
        at += 2;
      } else at += 1;
      strings.push(xml.subarray(at, at + length).toString("utf8"));
    } else {
      let length = xml.readUInt16LE(at);
      if (length & 0x8000) {
        length = ((length & 0x7fff) << 16) | xml.readUInt16LE(at + 2);
        at += 4;
      } else at += 2;
      strings.push(xml.subarray(at, at + length * 2).toString("utf16le"));
    }
  }
  return strings;
};

/** `package` of the first start element, which must be `<manifest>`. */
export const packageFromBinaryXml = (xml: Buffer): string => {
  try {
    return parsePackage(xml);
  } catch (error) {
    // A truncated chunk surfaces as an out-of-range read.
    if (error instanceof RangeError) throw invalid("binary XML truncated");
    throw error;
  }
};

const parsePackage = (xml: Buffer): string => {
  if (xml.length < 8 || xml.readUInt16LE(0) !== RES_XML)
    throw invalid("manifest is not binary XML");
  let offset = xml.readUInt16LE(2);
  let strings: string[] | null = null;
  while (offset + 8 <= xml.length) {
    const type = xml.readUInt16LE(offset);
    const size = xml.readUInt32LE(offset + 4);
    if (size < 8 || offset + size > xml.length)
      throw invalid("binary XML chunk corrupt");
    if (type === RES_STRING_POOL) strings = readStringPool(xml, offset);
    else if (type === RES_XML_START_ELEMENT) {
      if (!strings) throw invalid("binary XML has no string pool");
      const body = offset + xml.readUInt16LE(offset + 2);
      const name = strings[xml.readUInt32LE(body + 4)];
      if (name !== "manifest") throw invalid("root element is not manifest");
      const attributeStart = xml.readUInt16LE(body + 8);
      const attributeSize = xml.readUInt16LE(body + 10);
      const attributeCount = xml.readUInt16LE(body + 12);
      for (let index = 0; index < attributeCount; index += 1) {
        const attribute = body + attributeStart + index * attributeSize;
        if (strings[xml.readUInt32LE(attribute + 4)] !== "package") continue;
        const raw = xml.readUInt32LE(attribute + 8);
        const value = raw === 0xffffffff ? undefined : strings[raw];
        if (value && /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(value))
          return value;
        throw invalid("manifest package is not a package name");
      }
      throw invalid("manifest has no package");
    }
    offset += size;
  }
  throw invalid("binary XML has no manifest element");
};

/** The package name declared by the APK at `path`. */
export const apkPackageName = async (path: string): Promise<string> => {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size < EOCD_BYTES) throw invalid("not a ZIP");
    const read: Reader = async (position, length) => {
      if (position < 0 || position + length > size)
        throw invalid("read out of range");
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      if (bytesRead !== length) throw invalid("short read");
      return buffer;
    };
    return packageFromBinaryXml(inflate(await readManifestEntry(read, size)));
  } catch (error) {
    if (error instanceof RangeError) throw invalid("APK structure corrupt");
    throw error;
  } finally {
    await handle.close();
  }
};
