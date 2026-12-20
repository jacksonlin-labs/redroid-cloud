import { describe, expect, it } from "vitest";

import {
  IDLE_REFRESH_MS,
  RecordingSnapshots,
  RETRY_MS,
  SETTLE_MS,
} from "./recording-snapshots";

const harness = () => {
  let now = 0;
  const timers: Array<{ at: number; fn: () => void; cancelled: boolean }> = [];
  const dumps: Array<(xml: string | null) => void> = [];
  const readiness: boolean[] = [];
  const snapshots = new RecordingSnapshots({
    dump: () => new Promise((resolve) => dumps.push(resolve)),
    schedule: (fn, delay) => {
      const timer = { at: now + delay, fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    now: () => now,
    onReadyChange: (ready) => readiness.push(ready),
  });
  const advance = async (ms: number) => {
    now += ms;
    for (const timer of timers.filter((t) => !t.cancelled && t.at <= now)) {
      timer.cancelled = true;
      timer.fn();
    }
    await Promise.resolve();
  };
  const answer = async (xml: string | null) => {
    dumps.shift()!(xml);
    await Promise.resolve();
    await Promise.resolve();
  };
  return { snapshots, advance, answer, dumps, readiness };
};

describe("recording snapshots", () => {
  it("resolves a tap against the screen read before it, then waits for the next page", async () => {
    const { snapshots, advance, answer, dumps } = harness();
    snapshots.start();
    expect(snapshots.snapshotForTap()).toBeNull();
    await answer("<settings-home/>");
    expect(snapshots.snapshotForTap()).toBe("<settings-home/>");
    // The tap: snapshot taken first, then the input is noted.
    snapshots.noteInput();
    expect(snapshots.snapshotForTap()).toBeNull();
    await advance(SETTLE_MS);
    expect(dumps).toHaveLength(1);
    await answer("<network-page/>");
    expect(snapshots.snapshotForTap()).toBe("<network-page/>");
  });

  it("never serves a dump that started before the latest input", async () => {
    const { snapshots, advance, answer } = harness();
    snapshots.start();
    snapshots.noteInput(); // input while the first dump runs
    await answer("<launcher/>");
    expect(snapshots.snapshotForTap()).toBeNull();
    await advance(SETTLE_MS);
    await answer("<settings-home/>");
    expect(snapshots.snapshotForTap()).toBe("<settings-home/>");
  });

  it("retries a failed dump (mid-animation) and refreshes an idle screen", async () => {
    const { snapshots, advance, answer, dumps } = harness();
    snapshots.start();
    await answer(null);
    expect(snapshots.ready()).toBe(false);
    await advance(RETRY_MS);
    await answer("<page/>");
    expect(snapshots.ready()).toBe(true);
    await advance(IDLE_REFRESH_MS);
    expect(dumps).toHaveLength(1);
    await answer("<page-loaded/>");
    expect(snapshots.snapshotForTap()).toBe("<page-loaded/>");
  });

  it("treats a quick second tap on the same spot without a fresh snapshot as a repeat", () => {
    const { snapshots } = harness();
    expect(snapshots.isRepeatTap(418, 826, false)).toBe(false);
    expect(snapshots.isRepeatTap(424, 878, false)).toBe(true);
    // Far away, or resolved against a fresh snapshot: a real new tap.
    expect(snapshots.isRepeatTap(900, 300, false)).toBe(false);
    expect(snapshots.isRepeatTap(905, 305, true)).toBe(false);
  });

  it("publishes readiness for the recording badge", async () => {
    const { snapshots, answer, readiness } = harness();
    snapshots.start();
    await answer("<a/>");
    snapshots.noteInput();
    snapshots.stop();
    expect(readiness).toEqual([true, false]);
  });
});
