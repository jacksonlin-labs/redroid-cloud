import type { Sql } from "postgres";

import { isGatedCapability } from "./actions.js";
import type {
  AutomationCatalog,
  AutomationTarget,
  CapabilityState,
} from "./types.js";

const hostId = () => process.env.REDROID_CLOUD_HOST_ID?.trim() || "local";

export class PostgresAutomationCatalog implements AutomationCatalog {
  constructor(private readonly sql: Sql) {}

  async resolve(
    instanceIds: readonly string[],
  ): Promise<readonly AutomationTarget[]> {
    if (instanceIds.length === 0) return [];
    const rows = await this.sql<Array<{ instance_id: string }>>`
      SELECT controller_instance_id AS instance_id
      FROM device_bindings
      WHERE controller_instance_id = ANY(${instanceIds})
    `;
    const found = new Set(rows.map((row) => row.instance_id));
    const host = hostId();
    return instanceIds
      .filter((instanceId) => found.has(instanceId))
      .map((instanceId) => ({ instanceId, hostId: host }));
  }

  async capability(
    instanceId: string,
    capability: string,
  ): Promise<CapabilityState> {
    const [binding] = await this.sql<Array<{ id: string }>>`
      SELECT id FROM device_bindings
      WHERE controller_instance_id = ${instanceId}
      LIMIT 1
    `;
    if (!binding) return "unknown";
    const [row] = await this.sql<
      Array<{ state: string; stale_at: Date | string | null }>
    >`
      SELECT state, stale_at
      FROM device_capability_observations
      WHERE device_binding_id = ${binding.id} AND capability = ${capability}
      LIMIT 1
    `;
    if (!row) return isGatedCapability(capability) ? "unknown" : "supported";
    if (row.stale_at) {
      const staleAt =
        row.stale_at instanceof Date ? row.stale_at : new Date(row.stale_at);
      if (staleAt <= new Date()) return "stale";
    }
    if (
      row.state === "supported" ||
      row.state === "unsupported" ||
      row.state === "unknown"
    )
      return row.state;
    if (row.state === "disabled") return "disabled";
    return "unknown";
  }
}
