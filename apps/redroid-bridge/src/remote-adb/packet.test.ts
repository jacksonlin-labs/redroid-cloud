import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseAndroidPublicKey } from "./auth.js";
import {
  A_AUTH,
  A_CNXN,
  A_OKAY,
  A_WRTE,
  AUTH_RSAPUBLICKEY,
  AUTH_SIGNATURE,
  MAX_DATA,
  VERSION_SKIP_CHECKSUM,
} from "./constants.js";
import {
  commandName,
  encodePacket,
  HEADER_BYTES,
  PacketReader,
  parseConnectBanner,
} from "./packet.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/remote-adb/${name}`, import.meta.url));

const recorded = fixture("connect-client.bin");

describe("PacketReader on the recorded adb connect", () => {
  it("reads CNXN, AUTH(SIGNATURE) and AUTH(RSAPUBLICKEY)", () => {
    const packets = new PacketReader().push(recorded);
    expect(packets.map((packet) => commandName(packet.command))).toEqual([
      "CNXN",
      "AUTH",
      "AUTH",
    ]);
    const [cnxn, signature, publicKey] = packets;
    expect(cnxn).toMatchObject({ arg0: VERSION_SKIP_CHECKSUM, arg1: 1 << 20 });
    expect(signature).toMatchObject({ command: A_AUTH, arg0: AUTH_SIGNATURE });
    expect(signature!.data).toEqual(fixture("signature.bin"));
    expect(publicKey).toMatchObject({
      command: A_AUTH,
      arg0: AUTH_RSAPUBLICKEY,
    });
    expect(
      parseAndroidPublicKey(publicKey!.data.toString("utf8"))?.fingerprint,
    ).toBe(
      parseAndroidPublicKey(fixture("test-adbkey.pub").toString("utf8"))
        ?.fingerprint,
    );
  });

  it("reads the client's banner and features", () => {
    const banner = parseConnectBanner(
      new PacketReader().push(recorded)[0]!.data,
    );
    expect(banner.systemType).toBe("host");
    expect(banner.features).toEqual(
      expect.arrayContaining(["shell_v2", "cmd", "stat_v2", "abb_exec"]),
    );
  });

  it("gives the same packets when fed one byte at a time", () => {
    const reader = new PacketReader();
    const packets = [];
    for (const byte of recorded) packets.push(...reader.push(Buffer.of(byte)));
    expect(packets).toEqual(new PacketReader().push(recorded));
  });

  it("re-encodes each recorded packet to the recorded bytes", () => {
    const packets = new PacketReader().push(recorded);
    expect(
      Buffer.concat(
        packets.map((packet) =>
          encodePacket(packet.command, packet.arg0, packet.arg1, packet.data),
        ),
      ),
    ).toEqual(recorded);
  });
});

describe("PacketReader errors (constructed)", () => {
  it("refuses a wrong magic", () => {
    const bytes = encodePacket(A_OKAY, 1, 2);
    bytes.writeUInt32LE(0, 20);
    expect(() => new PacketReader().push(bytes)).toThrow(/magic/);
  });

  it("refuses an unknown command", () => {
    const bytes = encodePacket(0x12345678, 0, 0);
    expect(() => new PacketReader().push(bytes)).toThrow(/command 0x12345678/);
  });

  it("refuses data over maxdata from the header alone", () => {
    const header = encodePacket(A_WRTE, 1, 2).subarray(0, HEADER_BYTES);
    header.writeUInt32LE(MAX_DATA + 1, 12);
    expect(() => new PacketReader().push(header)).toThrow(/exceeds maxdata/);
  });

  it("applies the negotiated maxdata", () => {
    const reader = new PacketReader();
    reader.negotiate(VERSION_SKIP_CHECKSUM, 4096);
    expect(() =>
      reader.push(encodePacket(A_WRTE, 1, 2, Buffer.alloc(4097))),
    ).toThrow(/exceeds maxdata 4096/);
  });

  it("checks the checksum below VERSION_SKIP_CHECKSUM only", () => {
    const bytes = encodePacket(A_CNXN, 0x01000000, 4096, Buffer.from("host::"));
    bytes.writeUInt32LE(0, 16);
    expect(() => new PacketReader().push(Buffer.from(bytes))).toThrow(
      /checksum/,
    );
    const reader = new PacketReader();
    reader.negotiate(VERSION_SKIP_CHECKSUM, MAX_DATA);
    expect(reader.push(Buffer.from(bytes))).toHaveLength(1);
  });

  it("reads a maxdata packet sent one byte per chunk in linear time", () => {
    // A quadratic reader took minutes here; an unauthenticated client
    // controls the chunking.
    const bytes = encodePacket(A_WRTE, 1, 2, Buffer.alloc(MAX_DATA, 7));
    const reader = new PacketReader();
    const started = performance.now();
    const packets = [];
    for (let offset = 0; offset < bytes.length; offset += 1)
      packets.push(...reader.push(bytes.subarray(offset, offset + 1)));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(packets).toHaveLength(1);
    expect(packets[0]!.data.length).toBe(MAX_DATA);
  });

  it("waits for the rest of a split packet", () => {
    const bytes = encodePacket(A_WRTE, 7, 9, Buffer.from("abcdef"));
    const reader = new PacketReader();
    expect(reader.push(bytes.subarray(0, 27))).toEqual([]);
    expect(reader.push(bytes.subarray(27))).toEqual([
      { command: A_WRTE, arg0: 7, arg1: 9, data: Buffer.from("abcdef") },
    ]);
  });
});

describe("encodePacket", () => {
  it("fills the checksum and magic", () => {
    const bytes = encodePacket(A_OKAY, 3, 4, Buffer.from([1, 2, 250]));
    expect(bytes.readUInt32LE(12)).toBe(3);
    expect(bytes.readUInt32LE(16)).toBe(253);
    expect(bytes.readUInt32LE(20)).toBe((A_OKAY ^ 0xffffffff) >>> 0);
  });
});

describe("parseConnectBanner (constructed)", () => {
  it("reads device properties and a trailing NUL", () => {
    const banner = parseConnectBanner(
      Buffer.from(
        "device::ro.product.name=redroid;ro.product.model=Pixel;features=shell_v2,cmd\0",
      ),
    );
    expect(banner.systemType).toBe("device");
    expect(banner.properties.get("ro.product.model")).toBe("Pixel");
    expect(banner.features).toEqual(["shell_v2", "cmd"]);
  });

  it("has no features when the banner has none", () => {
    expect(parseConnectBanner(Buffer.from("host::")).features).toEqual([]);
  });
});
