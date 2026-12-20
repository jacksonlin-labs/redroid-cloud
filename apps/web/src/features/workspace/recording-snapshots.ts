/**
 * UI snapshots for "save as script" recording.
 *
 * A tap is resolved to a selector against the screen the operator saw when
 * they tapped. The recorder used to start a uiautomator dump on pointer-down,
 * concurrently with the tap itself: the dump could see the page the tap had
 * already opened, came back empty while a previous dump was still running,
 * and failed during Settings' launch animation. On LAN two taps on "Network &
 * internet" right after 「系统设置」 were recorded as coordinates.
 *
 * Now a snapshot is taken in the background once the screen has settled after
 * each recorded input (and refreshed while idle). A tap uses it only if no
 * input happened since that snapshot was requested; otherwise the tap is
 * recorded by coordinates, never matched against an outdated screen.
 */

export type ScheduleFn = (callback: () => void, delayMs: number) => () => void;

export type RecordingSnapshotDeps = {
  dump: () => Promise<string | null>;
  schedule: ScheduleFn;
  now: () => number;
  onReadyChange?: (ready: boolean) => void;
};

/** Wait this long after an input before snapshotting: page transitions. */
export const SETTLE_MS = 1_000;
/** Refresh the snapshot of an idle screen, for content that loads by itself. */
export const IDLE_REFRESH_MS = 4_000;
/** A failed dump (e.g. mid-animation) is retried after this long. */
export const RETRY_MS = 800;
/** A second tap this close in space and time, before the screen was re-read, repeats the first. */
export const REPEAT_TAP_PX = 100;
export const REPEAT_TAP_MS = 3_000;

type Snapshot = { generation: number; xml: string };

export class RecordingSnapshots {
  private generation = 0;
  private latest: Snapshot | null = null;
  private inFlight = false;
  private active = false;
  private cancelTimer: (() => void) | null = null;
  private lastReady = false;
  private lastTap: { x: number; y: number; at: number } | null = null;

  constructor(private readonly deps: RecordingSnapshotDeps) {}

  start(): void {
    this.active = true;
    this.generation += 1;
    this.latest = null;
    this.lastTap = null;
    this.publish();
    this.request();
  }

  stop(): void {
    this.active = false;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.publish();
  }

  /** Whether a tap now would be resolved against the current screen. */
  ready(): boolean {
    return this.latest !== null && this.latest.generation === this.generation;
  }

  /**
   * The snapshot for a tap happening now, or null when the screen may have
   * changed since the last one. Call before sending the input, then
   * noteInput().
   */
  snapshotForTap(): string | null {
    return this.ready() ? (this.latest?.xml ?? null) : null;
  }

  /**
   * A tap that had no fresh snapshot and lands next to the previous tap within
   * a few seconds is the operator tapping again because the screen had not
   * reacted yet; recording it would replay as a tap on the next page.
   */
  isRepeatTap(x: number, y: number, hadSnapshot: boolean): boolean {
    const previous = this.lastTap;
    const now = this.deps.now();
    this.lastTap = { x, y, at: now };
    if (hadSnapshot || !previous) return false;
    return (
      Math.hypot(x - previous.x, y - previous.y) <= REPEAT_TAP_PX &&
      now - previous.at <= REPEAT_TAP_MS
    );
  }

  /** Every recorded input: the screen may change, so re-read it once settled. */
  noteInput(): void {
    this.generation += 1;
    this.publish();
    this.scheduleRequest(SETTLE_MS);
  }

  private scheduleRequest(delayMs: number): void {
    if (!this.active) return;
    this.cancelTimer?.();
    this.cancelTimer = this.deps.schedule(() => {
      this.cancelTimer = null;
      this.request();
    }, delayMs);
  }

  private request(): void {
    if (!this.active) return;
    if (this.inFlight) return;
    const generation = this.generation;
    this.inFlight = true;
    void this.deps.dump().then(
      (xml) => this.settle(generation, xml),
      () => this.settle(generation, null),
    );
  }

  private settle(generation: number, xml: string | null): void {
    this.inFlight = false;
    if (!this.active) return;
    if (generation !== this.generation) {
      // An input arrived while this dump ran; its own settle timer (or this)
      // takes the next one.
      if (!this.cancelTimer) this.scheduleRequest(SETTLE_MS);
      return;
    }
    if (xml === null || xml.trim() === "") {
      this.scheduleRequest(RETRY_MS);
      return;
    }
    this.latest = { generation, xml };
    this.publish();
    this.scheduleRequest(IDLE_REFRESH_MS);
  }

  private publish(): void {
    const ready = this.active && this.ready();
    if (ready === this.lastReady) return;
    this.lastReady = ready;
    this.deps.onReadyChange?.(ready);
  }
}
