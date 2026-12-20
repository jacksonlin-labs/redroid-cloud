/**
 * What the bridge says about itself on `/health` and
 * `/internal/v1/capabilities`. With the STF backend gone (SR-T37) the only
 * dependency is the local adb server (5038), so health is a `host:version`
 * round trip, and every message group is native with the platform holding
 * the lease. `/health` keeps its shape (03 §3.1); capabilities lost the three
 * fields that described STF identities and the STF lease (SR-T38, 03 §10).
 */

import {
  STF_CONTRACT_VERSION,
  type BridgeHealth,
  type BridgeCapabilities,
} from "@redroid/redroid-contract";

import { adbHostQuery, type AdbServer } from "./adb-host.js";

export interface BridgeStatusOptions {
  adb: AdbServer;
  now?: () => Date;
  /** Replaces the `host:version` probe in tests. */
  probe?: () => Promise<unknown>;
}

export class BridgeStatus {
  private readonly clock: () => Date;
  private readonly probe: () => Promise<unknown>;
  private consecutiveFailures = 0;
  private lastSuccessAt: string | null = null;

  constructor(options: BridgeStatusOptions) {
    this.clock = options.now ?? (() => new Date());
    this.probe =
      options.probe ??
      (() =>
        adbHostQuery(
          { ...options.adb, connectTimeoutMs: 2_000 },
          "host:version",
        ));
  }

  /**
   * Answers whatever the adb server does: an unreachable server is reported
   * as `unavailable` in the body, not as an HTTP failure, as STF's outage
   * used to be.
   */
  async health(): Promise<BridgeHealth> {
    let healthy: boolean;
    try {
      await this.probe();
      healthy = true;
    } catch {
      healthy = false;
    }
    if (healthy) {
      this.consecutiveFailures = 0;
      this.lastSuccessAt = this.clock().toISOString();
    } else this.consecutiveFailures += 1;
    return {
      status: healthy ? "healthy" : "unavailable",
      stfVersion: STF_CONTRACT_VERSION,
      circuit: healthy ? "closed" : "open",
      consecutiveFailures: this.consecutiveFailures,
      lastSuccessAt: this.lastSuccessAt,
      checkedAt: this.clock().toISOString(),
    };
  }

  /**
   * `deviceBackend` is constant now; it stays in the answer so a platform
   * that still reads it sees all native and the platform lease.
   * `remoteAdbPorts` is null when the relay is not running.
   */
  capabilities(
    phase4Enabled: boolean,
    remoteAdbPorts: { min: number; max: number } | null,
  ): BridgeCapabilities {
    return {
      contractVersion: STF_CONTRACT_VERSION,
      devices: "supported",
      groups: "supported",
      adbPublicKeyAdd: "supported",
      adbPublicKeyListDelete: "adapter-limited",
      dataPlane: phase4Enabled ? "redroid-control-v1" : "phase4-disabled",
      observedAt: this.clock().toISOString(),
      deviceBackend: {
        commands: "native",
        screen: "native",
        remoteAdb: "native",
        lease: "platform",
        remoteAdbPorts,
      },
    };
  }
}
