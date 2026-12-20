/**
 * `logcat -B` binary records (AOSP `liblog` `logger_entry`):
 *
 *   u16 len        payload bytes after the header
 *   u16 hdr_size   0 on v1 (header is 20 bytes), else the header size
 *   i32 pid, u32 tid, u32 sec, u32 nsec, [u32 lid], [u32 uid]
 *   payload        u8 priority, tag NUL, message NUL
 *
 * Android 12+ writes hdr_size 28 (with lid and uid). Fields past nsec are
 * skipped. `len` is a u16, so the 64 KiB bound of 01 §5.7 can never trip; the
 * logger caps a payload at 4068 bytes (`LOGGER_ENTRY_MAX_PAYLOAD`), so anything
 * over 8 KiB means the stream is corrupt, not a big entry.
 */

export const LOGCAT_MAX_ENTRY_BYTES = 8 * 1024;
const V1_HEADER_BYTES = 20;
const MIN_HEADER_BYTES = 20;

export interface LogcatRecord {
  pid: number;
  tid: number;
  sec: number;
  nsec: number;
  priority: number;
  tag: string;
  message: string;
}

const corrupt = (message: string) =>
  Object.assign(new Error(message), { code: "ADB_PROTOCOL_ERROR" });

/** Reassembles records from arbitrarily chunked reads. */
export class LogcatParser {
  private carry: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): LogcatRecord[] {
    this.carry =
      this.carry.length === 0 ? chunk : Buffer.concat([this.carry, chunk]);
    const records: LogcatRecord[] = [];
    let offset = 0;
    while (this.carry.length - offset >= 4) {
      const length = this.carry.readUInt16LE(offset);
      const declared = this.carry.readUInt16LE(offset + 2);
      const header = declared === 0 ? V1_HEADER_BYTES : declared;
      if (header < MIN_HEADER_BYTES || header > 128)
        throw corrupt(`logcat header size ${declared} is not a logger_entry`);
      if (length > LOGCAT_MAX_ENTRY_BYTES)
        throw corrupt(`logcat entry of ${length} bytes`);
      if (this.carry.length - offset < header + length) break;
      const payload = this.carry.subarray(
        offset + header,
        offset + header + length,
      );
      const tagEnd = payload.indexOf(0, 1);
      const tag =
        tagEnd < 0 ? payload.subarray(1) : payload.subarray(1, tagEnd);
      const rest = tagEnd < 0 ? Buffer.alloc(0) : payload.subarray(tagEnd + 1);
      const messageEnd = rest.indexOf(0);
      records.push({
        pid: this.carry.readInt32LE(offset + 4),
        tid: this.carry.readUInt32LE(offset + 8),
        sec: this.carry.readUInt32LE(offset + 12),
        nsec: this.carry.readUInt32LE(offset + 16),
        priority: payload.length > 0 ? payload.readUInt8(0) : 0,
        tag: tag.toString("utf8"),
        message: (messageEnd < 0 ? rest : rest.subarray(0, messageEnd))
          .toString("utf8")
          .replace(/\n+$/, ""),
      });
      offset += header + length;
    }
    this.carry = this.carry.subarray(offset);
    return records;
  }

  /** Bytes held back waiting for the rest of a record. */
  get pending(): number {
    return this.carry.length;
  }
}
