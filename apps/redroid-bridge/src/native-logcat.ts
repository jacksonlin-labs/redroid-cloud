/**
 * Native Logcat for the commands group (01 §5.7): binary `logcat -B` records
 * from 5038, parsed by `adb-logcat.ts`, with the STF backend's semantics:
 *
 * - it starts with the device's ring buffer and then follows it, as adbkit's
 *   `openLogcat({ clear: false })` did; the device buffer is never cleared;
 * - the level is a minimum priority applied here — `logcat -B` ignores
 *   filter specs entirely (fixtures README), which is also why STF's adbkit
 *   filtered on the client; pid / tid / tag / text / since filters,
 *   10 000-entry and 8 MiB retention and the export format are unchanged;
 * - an entry's `level` is the numeric Android priority, as STF sent it.
 *
 * It polls instead of holding one `logcat -B` open: on Android 13 binary
 * logcat flushes its stdout only every 4 KiB, so a new line took ~51 s to
 * arrive on an idle LAN device (and `-B -T` streamed nothing at all). A dump
 * (`-d`) exits and therefore flushes, so the first poll dumps the ring buffer
 * and each later one asks for `-T <time>` with a one-second overlap; records
 * already seen inside the overlap are dropped by identity.
 *
 * The ring buffer can be megabytes, so entries are emitted at the pace the
 * control socket drains; anything still queued past 10 000 entries is only
 * retained (and exportable), not pushed live.
 */

import type { Phase4ClientMessage } from "@redroid/redroid-contract";

import type { AdbExecutor } from "./adb-exec.js";
import { LogcatParser, type LogcatRecord } from "./adb-logcat.js";
import type { DeviceChannel } from "./device-backend.js";
import { androidLogPriority } from "./device-shared.js";
import type { Phase5ContentRegistry } from "./phase5-content.js";

type LogcatStart = Extract<Phase4ClientMessage, { type: "logcat.start" }>;
type LogcatExport = Extract<Phase4ClientMessage, { type: "logcat.export" }>;
type Level = LogcatStart["payload"]["level"];

export interface LogcatEntry {
  sequence: number;
  timestamp: string;
  pid: number;
  tid: number;
  level: string;
  tag: string;
  text: string;
}

const MAX_RETAINED_ENTRIES = 10_000;
const MAX_RETAINED_BYTES = 8 * 1024 * 1024;
const MAX_QUEUED_ENTRIES = 10_000;
const EMIT_PAUSE_BYTES = 512 * 1024;
const EMIT_RETRY_MS = 20;
const POLL_INTERVAL_MS = 500;
/** How far each poll reaches back before the newest record already seen. */
const POLL_OVERLAP_MS = 1_000;

const recordMs = (record: LogcatRecord) =>
  record.sec * 1000 + Math.floor(record.nsec / 1_000_000);
const recordKey = (record: LogcatRecord) =>
  `${record.sec}.${record.nsec}.${record.pid}.${record.tid}.${record.priority}.${record.tag}\0${record.message}`;
/** `logcat -T` takes `sssss.mmm`. */
export const logcatSince = (ms: number) =>
  `${Math.floor(ms / 1000)}.${String(Math.max(0, ms % 1000)).padStart(3, "0")}`;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

/** The entry shape the STF backend sends, built from a binary record. */
export const logcatEntryFromRecord = (
  record: LogcatRecord,
  sequence: number,
): LogcatEntry => ({
  sequence,
  timestamp: new Date(
    record.sec * 1000 + Math.floor(record.nsec / 1_000_000),
  ).toISOString(),
  pid: Math.max(0, record.pid | 0),
  tid: Math.max(0, record.tid | 0),
  level: String(record.priority).slice(0, 16),
  tag: record.tag.slice(0, 128),
  text: record.message.slice(0, 8192),
});

export class NativeLogcat {
  private entries: LogcatEntry[] = [];
  private bytes = 0;
  private sequence = 0;
  private running = false;
  private minPriority = 0;
  private filters: LogcatStart["payload"]["filters"] | null = null;
  private stream: AbortController | null = null;
  private queue: LogcatEntry[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly channel: DeviceChannel,
    private readonly adb: AdbExecutor,
    private readonly contentRegistry: Phase5ContentRegistry,
  ) {}

  private state(running = this.running) {
    this.channel.emit("logcat.state", {
      running,
      retainedEntries: this.entries.length,
      retainedBytes: this.bytes,
      exportRef: null,
    });
  }

  async start(
    payload: LogcatStart["payload"],
  ): Promise<Record<string, unknown>> {
    // Restarting replaces the running stream, as the STF plugin did.
    this.stopStream();
    this.filters = payload.filters;
    this.minPriority = androidLogPriority(payload.level as Level);
    const stream = new AbortController();
    this.stream = stream;
    this.running = true;
    void this.poll(stream)
      .then(
        () => this.ended(stream),
        () => this.ended(stream),
      )
      .catch(() => undefined);
    await this.channel.audit("stf.control.logcat-start", {
      level: payload.level,
    });
    this.state();
    return {};
  }

  async stop(): Promise<Record<string, unknown>> {
    this.stopStream();
    this.running = false;
    this.filters = null;
    await this.channel.audit("stf.control.logcat-stop");
    this.state(false);
    return {};
  }

  clearView(): Record<string, unknown> {
    this.entries.length = 0;
    this.bytes = 0;
    this.channel.emit("logcat.state", {
      running: this.running,
      retainedEntries: 0,
      retainedBytes: 0,
      exportRef: null,
    });
    return {};
  }

  async export(
    payload: LogcatExport["payload"],
  ): Promise<Record<string, unknown>> {
    const grant = this.channel.grant;
    const bytes = Buffer.from(
      payload.format === "jsonl"
        ? this.entries.map((entry) => JSON.stringify(entry)).join("\n")
        : this.entries
            .map(
              (entry) =>
                `${entry.timestamp} ${entry.pid}:${entry.tid} ${entry.level}/${entry.tag}: ${entry.text}`,
            )
            .join("\n"),
    );
    const stored = await this.contentRegistry.putBuffer({
      grant,
      kind: "logcat",
      capability: "logcat.export",
      fileName: `logcat-${grant.instanceId}.${payload.format === "jsonl" ? "jsonl" : "txt"}`,
      contentType:
        payload.format === "jsonl"
          ? "application/x-ndjson"
          : "text/plain; charset=utf-8",
      bytes,
      maxBytes: 32 * 1024 * 1024,
    });
    await this.channel.audit("stf.control.logcat-export", {
      entries: this.entries.length,
      bytes: bytes.length,
    });
    this.channel.emit("transfer.ready", {
      kind: "logcat",
      ref: stored.ref,
      size: stored.size,
      expiresAt: stored.expiresAt,
    });
    return { ref: stored.ref, size: stored.size };
  }

  close() {
    this.stopStream();
    this.running = false;
    this.queue = [];
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  /**
   * Dumps, then polls with `-T` until aborted. A failed dump (device gone,
   * adb server down) ends the loop, and `ended` reports it once.
   */
  private async poll(stream: AbortController) {
    const serial = this.channel.grant.serial;
    let newestMs = -1;
    let seen = new Map<string, number>();
    while (!stream.signal.aborted) {
      const parser = new LogcatParser();
      const records: LogcatRecord[] = [];
      await this.adb.streamExec(
        serial,
        newestMs < 0
          ? "logcat -B -d"
          : `logcat -B -d -T ${logcatSince(newestMs - POLL_OVERLAP_MS)}`,
        (chunk) => {
          records.push(...parser.push(chunk));
        },
        stream.signal,
      );
      if (stream.signal.aborted) return;
      for (const record of records) {
        const ms = recordMs(record);
        const key = recordKey(record);
        if (seen.has(key)) continue;
        if (newestMs >= 0 && ms < newestMs - POLL_OVERLAP_MS) continue;
        seen.set(key, ms);
        if (ms > newestMs) newestMs = ms;
        this.accept(record);
      }
      if (newestMs < 0) newestMs = Date.now();
      // Only the overlap window can come back again.
      const floor = newestMs - POLL_OVERLAP_MS;
      if (seen.size > 0)
        seen = new Map([...seen].filter(([, ms]) => ms >= floor));
      await pause(POLL_INTERVAL_MS, stream.signal);
    }
  }

  private stopStream() {
    this.stream?.abort();
    this.stream = null;
  }

  /** The poll loop stopped on its own (device or adb gone): say so once. */
  private ended(stream: AbortController) {
    if (this.stream !== stream) return;
    this.stream = null;
    if (!this.running) return;
    this.running = false;
    this.state(false);
  }

  private accept(record: LogcatRecord) {
    if (!this.running || record.priority < this.minPriority) return;
    const entry = logcatEntryFromRecord(record, this.sequence++);
    const filters = this.filters;
    if (filters && filters.pid !== null && entry.pid !== filters.pid) return;
    if (filters && filters.tid !== null && entry.tid !== filters.tid) return;
    if (
      filters?.tag &&
      !entry.tag.toLocaleLowerCase().includes(filters.tag.toLocaleLowerCase())
    )
      return;
    if (
      filters?.text &&
      !entry.text.toLocaleLowerCase().includes(filters.text.toLocaleLowerCase())
    )
      return;
    if (filters?.since && entry.timestamp < filters.since) return;
    const size = Buffer.byteLength(JSON.stringify(entry));
    while (
      this.entries.length &&
      (this.entries.length >= MAX_RETAINED_ENTRIES ||
        this.bytes + size > MAX_RETAINED_BYTES)
    ) {
      const removed = this.entries.shift();
      if (removed) this.bytes -= Buffer.byteLength(JSON.stringify(removed));
    }
    this.entries.push(entry);
    this.bytes += size;
    this.queue.push(entry);
    if (this.queue.length > MAX_QUEUED_ENTRIES)
      this.queue.splice(0, this.queue.length - MAX_QUEUED_ENTRIES);
    this.scheduleFlush(0);
  }

  private scheduleFlush(delayMs: number) {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, delayMs);
  }

  private flush() {
    while (this.queue.length > 0) {
      if (this.channel.bufferedAmount() > EMIT_PAUSE_BYTES) {
        this.scheduleFlush(EMIT_RETRY_MS);
        return;
      }
      const entry = this.queue.shift();
      if (entry) this.channel.emit("logcat.entry", entry);
    }
  }
}
