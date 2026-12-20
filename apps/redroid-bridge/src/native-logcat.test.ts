import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import {
  phase4ServerMessageSchema,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import { AdbExecutor } from "./adb-exec.js";
import type { AuditMetadata, DeviceChannel } from "./device-backend.js";
import { NativeLogcat, type LogcatEntry } from "./native-logcat.js";
import { Phase5ContentRegistry } from "./phase5-content.js";
import {
  startFakeAdbServer,
  until,
  type FakeAdbServer,
} from "./testing/fake-adb-server.js";

const root = new URL("../fixtures/adb/", import.meta.url);
const versions = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const dump = (version: string) =>
  readFileSync(new URL(`${version}/logcat-B-dump.bin`, root));
const marker = (version: string): string =>
  JSON.parse(readFileSync(new URL(`${version}/manifest.json`, root), "utf8"))
    .logMarker;

const grant = {
  serial: "127.0.0.1:56000",
  instanceId: "ins-1",
  controlSessionId: "11111111-1111-4111-8111-111111111111",
  userId: "33333333-3333-4333-8333-333333333333",
  webSessionId: "22222222-2222-4222-8222-222222222222",
  capabilities: ["logcat", "logcat.export"],
} as unknown as Phase4TicketGrant;

let server: FakeAdbServer | null = null;
let dir = "";
afterEach(async () => {
  await server?.close();
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/**
 * Answers each `exec:logcat …` with `answer(n, service)`: a recording (which
 * starts with the service OKAY), or "fail" for a device that went away.
 */
const setup = async (
  answer: (index: number, service: string) => Buffer | "fail",
) => {
  const services: string[] = [];
  let polls = 0;
  server = await startFakeAdbServer((service, connection) => {
    if (service.startsWith("host:transport:")) {
      connection.okay();
      return;
    }
    services.push(service);
    const reply = answer(polls++, service);
    if (reply === "fail") connection.fail("device offline");
    else connection.socket.end(reply);
  });
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const audits: Array<{ action: string; metadata?: AuditMetadata }> = [];
  let buffered = 0;
  const channel = {
    grant,
    emit: (type: string, payload: Record<string, unknown>) => {
      phase4ServerMessageSchema.parse({ version: 1, type, payload });
      events.push({ type, payload });
    },
    bufferedAmount: () => buffered,
    audit: async (action: string, metadata?: AuditMetadata) => {
      audits.push({ action, ...(metadata ? { metadata } : {}) });
    },
  } as unknown as DeviceChannel;
  dir = mkdtempSync(path.join(tmpdir(), "sr-t9-"));
  const registry = new Phase5ContentRegistry(dir);
  const logcat = new NativeLogcat(
    channel,
    new AdbExecutor({ host: "127.0.0.1", port: server.port }),
    registry,
  );
  const entries = () =>
    events
      .filter((event) => event.type === "logcat.entry")
      .map((event) => event.payload as unknown as LogcatEntry);
  return {
    logcat,
    events,
    audits,
    services,
    polls: () => polls,
    entries,
    setBuffered: (value: number) => {
      buffered = value;
    },
  };
};

const filters = {
  pid: null,
  tid: null,
  tag: "",
  text: "",
  since: null,
};
const OKAY = Buffer.from("OKAY");
/** One `logger_entry` v2 record (构造), `ms` after the epoch. */
const record = (ms: number, tag: string, message: string, priority = 5) => {
  const payload = Buffer.from([
    priority,
    ...Buffer.from(`${tag}\0${message}\0`),
  ]);
  const header = Buffer.alloc(28);
  header.writeUInt16LE(payload.length, 0);
  header.writeUInt16LE(28, 2);
  header.writeInt32LE(4242, 4);
  header.writeUInt32LE(4242, 8);
  header.writeUInt32LE(Math.floor(ms / 1000), 12);
  header.writeUInt32LE((ms % 1000) * 1_000_000, 16);
  return Buffer.concat([header, payload]);
};
const stateEvents = (
  events: Array<{ type: string; payload: Record<string, unknown> }>,
) => events.filter((event) => event.type === "logcat.state");

describe.each(versions)(
  "native logcat on the Android %s recording",
  (version) => {
    it("dumps the ring buffer first, then polls with -T and an overlap; never -c", async () => {
      const { logcat, services, entries, polls } = await setup((index) =>
        index === 0 ? dump(version) : OKAY,
      );
      await logcat.start({ level: "verbose", filters });
      await until(() => entries().length === 200 && polls() >= 3, 5_000);
      logcat.close();
      expect(services[0]).toBe("exec:logcat -B -d");
      const newest = Math.max(
        ...entries().map((entry) => Date.parse(entry.timestamp)),
      );
      expect(services[1]).toBe(
        `exec:logcat -B -d -T ${Math.floor((newest - 1000) / 1000)}.${String((newest - 1000) % 1000).padStart(3, "0")}`,
      );
      expect(services.every((service) => !/ -c\b/.test(service))).toBe(true);
    });

    it("drops records the overlap brings back and delivers new ones", async () => {
      const newer = record(Date.now() + 60_000, "SRT9", "after the dump");
      const { logcat, entries } = await setup((index) =>
        index === 0
          ? dump(version)
          : Buffer.concat([
              dump(version),
              index >= 2 ? newer : Buffer.alloc(0),
            ]),
      );
      await logcat.start({ level: "verbose", filters });
      await until(() => entries().length === 201, 5_000);
      await new Promise((resolve) => setTimeout(resolve, 700));
      logcat.close();
      expect(entries()).toHaveLength(201);
      expect(entries().at(-1)).toMatchObject({
        tag: "SRT9",
        text: "after the dump",
        level: "5",
      });
      expect(new Set(entries().map((entry) => entry.sequence)).size).toBe(201);
    });

    it("applies the level as a minimum priority and the tag / text filters here", async () => {
      const { logcat, entries, audits, events } = await setup((index) =>
        index === 0 ? dump(version) : OKAY,
      );
      const tag = marker(version);
      await logcat.start({
        level: "warn",
        filters: { ...filters, tag: "srfixture", text: tag },
      });
      await until(() => entries().length === 2);
      await new Promise((resolve) => setTimeout(resolve, 50));
      logcat.close();
      expect(
        entries().map(({ level, tag: entryTag, text }) => ({
          level,
          tag: entryTag,
          text,
        })),
      ).toEqual([
        { level: "5", tag: "SRFIXTURE", text: `warn ${tag} 世界` },
        { level: "6", tag: "SRFIXTURE", text: `error ${tag}` },
      ]);
      const [warn] = entries();
      expect(warn?.pid).toBeGreaterThan(0);
      expect(warn?.tid).toBe(warn?.pid);
      expect(Date.parse(warn?.timestamp ?? "")).toBeGreaterThan(
        Date.parse("2026-01-01"),
      );
      expect(audits[0]).toEqual({
        action: "stf.control.logcat-start",
        metadata: { level: "warn" },
      });
      expect(stateEvents(events)[0]?.payload).toMatchObject({ running: true });
    });

    it("reports running:false once when the device goes away", async () => {
      const { logcat, events } = await setup((index) =>
        index === 0 ? dump(version) : "fail",
      );
      await logcat.start({ level: "verbose", filters });
      await until(
        () =>
          stateEvents(events).some((event) => event.payload.running === false),
        5_000,
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(
        stateEvents(events).filter((event) => event.payload.running === false),
      ).toHaveLength(1);
    });

    it("stops, clears only the view, and exports what was retained", async () => {
      const { logcat, entries, events, audits } = await setup((index) =>
        index === 0 ? dump(version) : OKAY,
      );
      await logcat.start({ level: "info", filters });
      await until(() => entries().length > 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await logcat.stop();
      expect(events.at(-1)).toMatchObject({
        type: "logcat.state",
        payload: { running: false },
      });
      const exported = await logcat.export({ format: "text" });
      expect(Number(exported.size)).toBeGreaterThan(0);
      expect(events.at(-1)?.type).toBe("transfer.ready");
      expect(audits.map((entry) => entry.action)).toEqual([
        "stf.control.logcat-start",
        "stf.control.logcat-stop",
        "stf.control.logcat-export",
      ]);
      // The audit carries counts only, never log content.
      expect(audits[2]?.metadata).toEqual({
        entries: entries().length,
        bytes: exported.size,
      });
      logcat.clearView();
      expect(events.at(-1)).toEqual({
        type: "logcat.state",
        payload: {
          running: false,
          retainedEntries: 0,
          retainedBytes: 0,
          exportRef: null,
        },
      });
    });

    it("holds live entries while the socket is behind and keeps retaining them", async () => {
      const { logcat, entries, setBuffered } = await setup((index) =>
        index === 0 ? dump(version) : OKAY,
      );
      setBuffered(4 * 1024 * 1024);
      await logcat.start({ level: "verbose", filters });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(entries()).toHaveLength(0);
      const exported = await logcat.export({ format: "jsonl" });
      expect(Number(exported.size)).toBeGreaterThan(0);
      setBuffered(0);
      await until(() => entries().length === 200);
      logcat.close();
    });
  },
);

describe("native logcat retention (构造)", () => {
  it("keeps at most 10 000 entries", async () => {
    const start = Date.now() - 600_000;
    const records = [OKAY];
    for (let index = 0; index < 10_050; index += 1)
      records.push(record(start + index, "T", `m${index}`, 4));
    const { logcat, events } = await setup((index) =>
      index === 0 ? Buffer.concat(records) : "fail",
    );
    await logcat.start({ level: "verbose", filters });
    await until(
      () =>
        stateEvents(events).some((event) => event.payload.running === false),
      5_000,
    );
    const ended = stateEvents(events).find(
      (event) => event.payload.running === false,
    );
    expect(ended?.payload.retainedEntries).toBe(10_000);
  });
});
