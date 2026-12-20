import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { LogcatParser, type LogcatRecord } from "./adb-logcat.js";

const root = new URL("../fixtures/adb/", import.meta.url);
const versions = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
/** The recording minus the service OKAY that precedes the stream. */
const recording = (version: string, name: string) => {
  const bytes = readFileSync(new URL(`${version}/${name}`, root));
  expect(bytes.subarray(0, 4).toString("ascii")).toBe("OKAY");
  return bytes.subarray(4);
};
const marker = (version: string): string =>
  JSON.parse(readFileSync(new URL(`${version}/manifest.json`, root), "utf8"))
    .logMarker;
const parseAll = (bytes: Buffer, pieces: number[]) => {
  const parser = new LogcatParser();
  const records: LogcatRecord[] = [];
  let offset = 0;
  for (const size of pieces) {
    records.push(...parser.push(bytes.subarray(offset, offset + size)));
    offset += size;
  }
  records.push(...parser.push(bytes.subarray(offset)));
  return { records, pending: parser.pending };
};

describe.each(versions)("Android %s logcat -B", (version) => {
  it("parses the whole dump and the three SRFIXTURE records exactly", () => {
    const bytes = recording(version, "logcat-B-dump.bin");
    const { records, pending } = parseAll(bytes, []);
    expect(pending).toBe(0);
    expect(records).toHaveLength(200);
    const tag = marker(version);
    // Earlier recordings left SRFIXTURE lines too; this run's carry its marker.
    const ours = records.filter(
      (record) => record.tag === "SRFIXTURE" && record.message.includes(tag),
    );
    expect(
      ours.map(({ priority, message }) => ({ priority, message })),
    ).toEqual([
      { priority: 4, message: `info ${tag}` },
      { priority: 5, message: `warn ${tag} 世界` },
      { priority: 6, message: `error ${tag}` },
    ]);
    // Each `log` call is its own single-threaded process.
    for (const record of ours) {
      expect(record.pid).toBeGreaterThan(0);
      expect(record.tid).toBe(record.pid);
    }
    expect(new Set(ours.map((record) => record.pid)).size).toBe(3);
    // Timestamps are recent and ordered within the writer.
    const [first, , last] = ours;
    expect(first?.sec).toBeGreaterThan(1_780_000_000);
    expect((last?.sec ?? 0) * 1e9 + (last?.nsec ?? 0)).toBeGreaterThanOrEqual(
      (first?.sec ?? 0) * 1e9 + (first?.nsec ?? 0),
    );
    for (const record of records) {
      expect(record.priority).toBeGreaterThanOrEqual(0);
      expect(record.priority).toBeLessThanOrEqual(8);
      expect(record.nsec).toBeLessThan(1_000_000_000);
    }
  });

  it("gives the same records however the stream is cut", () => {
    const bytes = recording(version, "logcat-B-dump.bin");
    const whole = parseAll(bytes, []).records;
    for (const pieces of [
      Array.from({ length: 2000 }, () => 1),
      [3, 7, 19, 1024, 5, 4096],
      Array.from({ length: 300 }, (_, index) => (index % 13) + 1),
    ])
      expect(parseAll(bytes, pieces).records).toEqual(whole);
  });

  it("parses the live stream recording", () => {
    const bytes = recording(version, "logcat-B-stream.bin");
    const { records, pending } = parseAll(bytes, []);
    expect(pending).toBe(0);
    // Android 13 `logcat -B -T` streams nothing (fixtures README); 14 does.
    if (bytes.length > 0)
      expect(
        records.some(
          (record) =>
            record.tag === "SRFIXTURE" &&
            record.message === `stream ${marker(version)}`,
        ),
      ).toBe(true);
  });
});

describe("LogcatParser on damaged input (构造)", () => {
  const header = (length: number, hdrSize: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt16LE(length, 0);
    bytes.writeUInt16LE(hdrSize, 2);
    return bytes;
  };

  it("treats a length over 8 KiB as corruption, not a big entry", () => {
    expect(() => new LogcatParser().push(header(8 * 1024 + 1, 28))).toThrow(
      /logcat entry of 8193 bytes/,
    );
    expect(new LogcatParser().push(header(4068, 28))).toEqual([]);
  });

  it("rejects a header size that is not a logger_entry", () => {
    expect(() => new LogcatParser().push(header(10, 4))).toThrow(
      /not a logger_entry/,
    );
  });

  it("reads a v1 record (hdr_size 0, 20-byte header)", () => {
    const payload = Buffer.concat([
      Buffer.from([3]),
      Buffer.from("Tag\0hello\n\0"),
    ]);
    const record = Buffer.alloc(20);
    record.writeUInt16LE(payload.length, 0);
    record.writeUInt16LE(0, 2);
    record.writeInt32LE(42, 4);
    record.writeUInt32LE(43, 8);
    record.writeUInt32LE(1_800_000_000, 12);
    record.writeUInt32LE(5, 16);
    expect(new LogcatParser().push(Buffer.concat([record, payload]))).toEqual([
      {
        pid: 42,
        tid: 43,
        sec: 1_800_000_000,
        nsec: 5,
        priority: 3,
        tag: "Tag",
        message: "hello",
      },
    ]);
  });
});
