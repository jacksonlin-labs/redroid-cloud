/**
 * ADB transport packets (01 §5.11, AOSP `adb/protocol.txt`): a 24-byte
 * little-endian header (command, arg0, arg1, data length, data checksum,
 * magic = command ^ 0xffffffff) followed by the data.
 *
 * Outgoing packets always carry the byte-sum checksum. Incoming checksums are
 * checked only while the negotiated version is below VERSION_SKIP_CHECKSUM,
 * which is also adbd's rule; before CNXN the version is VERSION_MIN, so the
 * client's CNXN itself is checked.
 */

import {
  A_AUTH,
  A_CLSE,
  A_CNXN,
  A_OKAY,
  A_OPEN,
  A_SYNC,
  A_WRTE,
  MAX_DATA,
  VERSION_MIN,
  VERSION_SKIP_CHECKSUM,
} from "./constants.js";

export const HEADER_BYTES = 24;

export interface AdbPacket {
  readonly command: number;
  readonly arg0: number;
  readonly arg1: number;
  readonly data: Buffer;
}

const COMMANDS: ReadonlyMap<number, string> = new Map([
  [A_SYNC, "SYNC"],
  [A_CNXN, "CNXN"],
  [A_AUTH, "AUTH"],
  [A_OPEN, "OPEN"],
  [A_OKAY, "OKAY"],
  [A_CLSE, "CLSE"],
  [A_WRTE, "WRTE"],
]);

export const protocolError = (message: string) =>
  Object.assign(new Error(message), { code: "ADB_PROTOCOL_ERROR" });

const byteSum = (data: Buffer): number => {
  let sum = 0;
  for (const byte of data) sum = (sum + byte) >>> 0;
  return sum;
};

/** The command's four-letter name, or its hex value when unknown. */
export const commandName = (command: number): string =>
  COMMANDS.get(command) ?? `0x${command.toString(16).padStart(8, "0")}`;

export const encodePacket = (
  command: number,
  arg0: number,
  arg1: number,
  data: Buffer = Buffer.alloc(0),
): Buffer => {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32LE(command >>> 0, 0);
  header.writeUInt32LE(arg0 >>> 0, 4);
  header.writeUInt32LE(arg1 >>> 0, 8);
  header.writeUInt32LE(data.length, 12);
  header.writeUInt32LE(byteSum(data), 16);
  header.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([header, data]);
};

/**
 * Incremental parser for the bytes a client sends. A header naming an
 * unknown command, a wrong magic, more data than `maxData`, or a wrong
 * checksum (when checked) throws ADB_PROTOCOL_ERROR; the connection is then
 * closed by the caller. The data length is checked from the header alone, so
 * an oversized packet is refused before its data is buffered.
 */
export class PacketReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private maxData = MAX_DATA;
  private version = VERSION_MIN;

  /** After CNXN: the negotiated maxdata and protocol version. */
  negotiate(version: number, maxData: number): void {
    this.version = version;
    this.maxData = maxData;
  }

  push(chunk: Buffer): AdbPacket[] {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.buffered += chunk.length;
    }
    const packets: AdbPacket[] = [];
    for (;;) {
      if (this.buffered < HEADER_BYTES) return packets;
      const header = this.peek(HEADER_BYTES);
      const command = header.readUInt32LE(0);
      const length = header.readUInt32LE(12);
      if (!COMMANDS.has(command))
        throw protocolError(`adb packet command ${commandName(command)}`);
      if (header.readUInt32LE(20) !== (command ^ 0xffffffff) >>> 0)
        throw protocolError(`adb packet magic for ${commandName(command)}`);
      if (length > this.maxData)
        throw protocolError(
          `adb packet data ${length} bytes exceeds maxdata ${this.maxData}`,
        );
      if (this.buffered < HEADER_BYTES + length) return packets;
      this.take(HEADER_BYTES);
      const data = this.take(length);
      if (
        this.version < VERSION_SKIP_CHECKSUM &&
        header.readUInt32LE(16) !== byteSum(data)
      )
        throw protocolError(`adb packet checksum for ${commandName(command)}`);
      packets.push({
        command,
        arg0: header.readUInt32LE(4),
        arg1: header.readUInt32LE(8),
        data,
      });
    }
  }

  private peek(count: number): Buffer {
    const first = this.chunks[0]!;
    if (first.length >= count) return first.subarray(0, count);
    // Merge once, so a packet arriving in tiny chunks does not re-copy
    // everything buffered on every push (quadratic, before auth).
    const merged = Buffer.concat(this.chunks);
    this.chunks = [merged];
    return merged.subarray(0, count);
  }

  private take(count: number): Buffer {
    if (count === 0) return Buffer.alloc(0);
    const all =
      this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const taken = Buffer.from(all.subarray(0, count));
    const rest = all.subarray(count);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
    return taken;
  }
}

export interface ConnectBanner {
  /** `host`, `device`, … the part before the first colon. */
  readonly systemType: string;
  readonly properties: ReadonlyMap<string, string>;
  readonly features: readonly string[];
}

/**
 * A CNXN banner: `<systemtype>:<serial>:<k=v;k=v;…>`, optionally ending in
 * a NUL. `features` is the comma-separated `features` property.
 */
export const parseConnectBanner = (data: Buffer): ConnectBanner => {
  const text = data.toString("utf8").replace(/\0+$/, "");
  const first = text.indexOf(":");
  const second = first < 0 ? -1 : text.indexOf(":", first + 1);
  const systemType = first < 0 ? text : text.slice(0, first);
  const properties = new Map<string, string>();
  if (second >= 0)
    for (const item of text.slice(second + 1).split(";")) {
      const equals = item.indexOf("=");
      if (equals > 0)
        properties.set(item.slice(0, equals), item.slice(equals + 1));
    }
  const features = properties.get("features");
  return {
    systemType,
    properties,
    features: features ? features.split(",").filter(Boolean) : [],
  };
};
