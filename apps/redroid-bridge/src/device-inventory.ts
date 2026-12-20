/**
 * The device list when the platform holds the lease (03 §3.2, SR-T28): what
 * the local adb server (5038) sees, in the same `StfDevice` shape the STF
 * client returns, so the platform reads both the same way.
 *
 * - present: listed by `host:devices-l` in state `device`;
 * - ready: present and `sys.boot_completed` is `1` — read when a device
 *   becomes present and re-read every 60 s once it said yes; a device still
 *   booting is read on every refresh, so it turns ready within ~5 s;
 * - using / ownerRef / remoteConnect*: always false / null; the platform
 *   keeps sessions itself, and the relay's endpoints are in 03 §3.4.
 *
 * The list is cached for 5 s; a snapshot older than 10 s reads as `stale`
 * (an adb server that stops answering keeps the last snapshot, marked stale).
 */

import type { StfDevice } from "@redroid/redroid-contract";

import { AdbExecutor } from "./adb-exec.js";
import { listDevices, type AdbServer } from "./adb-host.js";

export interface DeviceInventoryOptions {
  adb: AdbServer;
  now?: () => number;
  cacheMs?: number;
  staleMs?: number;
  readyRecheckMs?: number;
  /** Injectable for tests; reads `sys.boot_completed` over adb by default. */
  readReady?: (serial: string) => Promise<boolean>;
}

interface Snapshot {
  at: number;
  devices: Array<{ serial: string; present: boolean; ready: boolean }>;
}

export class DeviceInventory {
  private readonly adb: AdbServer;
  private readonly now: () => number;
  private readonly cacheMs: number;
  private readonly staleMs: number;
  private readonly readyRecheckMs: number;
  private readonly readReady: (serial: string) => Promise<boolean>;
  private snapshot: Snapshot | null = null;
  private refreshing: Promise<Snapshot> | null = null;
  /** Per serial: the last boot_completed answer and when it was read. */
  private readonly readiness = new Map<
    string,
    { ready: boolean; checkedAt: number }
  >();

  constructor(options: DeviceInventoryOptions) {
    this.now = options.now ?? Date.now;
    this.cacheMs = options.cacheMs ?? 5_000;
    this.staleMs = options.staleMs ?? 10_000;
    this.readyRecheckMs = options.readyRecheckMs ?? 60_000;
    const executor = new AdbExecutor(options.adb);
    this.readReady =
      options.readReady ??
      (async (serial) =>
        (
          await executor.runShell(serial, "getprop sys.boot_completed", {
            timeoutMs: 5_000,
            maxBytes: 64,
          })
        ).stdout
          .toString("utf8")
          .trim() === "1");
    this.adb = options.adb;
  }

  async list(): Promise<StfDevice[]> {
    const snapshot = await this.current();
    const freshness =
      this.now() - snapshot.at > this.staleMs ? "stale" : "fresh";
    const observedAt = new Date(snapshot.at).toISOString();
    return snapshot.devices.map((device) => ({
      ...device,
      using: false,
      ownerRef: null,
      remoteConnect: false,
      remoteConnectEndpoint: null,
      observedAt,
      freshness,
    }));
  }

  /** An unlisted serial is reported as not present rather than an error. */
  async get(serial: string): Promise<StfDevice> {
    const devices = await this.list();
    return (
      devices.find((device) => device.serial === serial) ?? {
        serial,
        present: false,
        ready: false,
        using: false,
        ownerRef: null,
        remoteConnect: false,
        remoteConnectEndpoint: null,
        observedAt:
          devices[0]?.observedAt ?? new Date(this.now()).toISOString(),
        freshness: devices[0]?.freshness ?? "fresh",
      }
    );
  }

  async batch(serials: readonly string[]) {
    const devices = await this.list();
    const wanted = new Set(serials);
    const found = devices.filter((device) => wanted.has(device.serial));
    const seen = new Set(found.map((device) => device.serial));
    return {
      devices: found,
      missingSerials: serials.filter((serial) => !seen.has(serial)),
      observedAt: found[0]?.observedAt ?? new Date(this.now()).toISOString(),
      freshness: found[0]?.freshness ?? ("fresh" as const),
    };
  }

  private async current(): Promise<Snapshot> {
    if (this.snapshot && this.now() - this.snapshot.at < this.cacheMs)
      return this.snapshot;
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null;
    });
    try {
      return await this.refreshing;
    } catch (error) {
      // Keep answering with the last snapshot; its age makes it stale.
      if (this.snapshot) return this.snapshot;
      throw error;
    }
  }

  private async refresh(): Promise<Snapshot> {
    const entries = await listDevices(this.adb);
    const at = this.now();
    const listed = new Set(entries.map((entry) => entry.serial));
    for (const serial of [...this.readiness.keys()])
      if (!listed.has(serial)) this.readiness.delete(serial);
    const devices = await Promise.all(
      entries.map(async (entry) => {
        const present = entry.state === "device";
        if (!present) {
          // Ready is read again as soon as it comes back.
          this.readiness.delete(entry.serial);
          return { serial: entry.serial, present, ready: false };
        }
        const known = this.readiness.get(entry.serial);
        if (known?.ready && at - known.checkedAt < this.readyRecheckMs)
          return { serial: entry.serial, present, ready: true };
        // A device that does not answer getprop is not ready to control.
        const ready = await this.readReady(entry.serial).catch(() => false);
        this.readiness.set(entry.serial, { ready, checkedAt: at });
        return { serial: entry.serial, present, ready };
      }),
    );
    this.snapshot = { at, devices };
    return this.snapshot;
  }
}
