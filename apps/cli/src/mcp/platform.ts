import type { DeviceLease, PlatformPort } from "@redroid/mcp-tools";

import { activeSessionFor, type PlatformClient } from "../client.js";
import { adbConnect } from "./adb.js";

/**
 * Leases this process holds, and gives back.
 *
 * The lease discipline is the part community Android MCP servers do not have,
 * and the part that matters most once several people share a pool: an agent
 * that crashes, runs out of context or is interrupted must not leave a device
 * occupied. Every lease taken here is released when the process exits, and the
 * control session's own idle timeout is the backstop for the case where the
 * process dies without running its exit handler.
 */
export function createPlatformPort(client: PlatformClient): PlatformPort & {
  releaseAll(): Promise<void>;
} {
  const held = new Map<string, DeviceLease>();

  const resolveInstance = async (needle: string) => {
    const instances = await client.listInstances();
    const match =
      instances.find((instance) => instance.id === needle) ??
      instances.find((instance) => instance.displayName === needle);
    if (!match)
      throw new Error(
        `找不到实例 ${needle}。可用：${instances
          .map((instance) => instance.displayName)
          .join("、")}`,
      );
    return match;
  };

  return {
    async listDevices() {
      const instances = await client.listInstances();
      return instances.map((instance) => ({
        id: instance.id,
        displayName: instance.displayName,
        state: instance.controller.observed,
        leased: held.has(instance.id),
      }));
    },

    async lease(instanceRef) {
      const instance = await resolveInstance(instanceRef);
      const existingLease = held.get(instance.id);
      if (existingLease) return existingLease;
      // Reuse a session the operator already holds rather than fighting the
      // console for the device; a second acquire would be refused anyway.
      const existing = activeSessionFor(
        await client.listControlSessions(),
        instance.id,
      );
      const session = existing ?? (await client.acquireControl(instance.id));
      const endpoint = await client.openRemoteAdb(session.id);
      await adbConnect(endpoint.endpoint);
      const lease: DeviceLease = {
        instanceId: instance.id,
        displayName: instance.displayName,
        controlSessionId: session.id,
        endpoint: endpoint.endpoint,
        expiresAt: endpoint.expiresAt,
      };
      held.set(instance.id, lease);
      return lease;
    },

    async release(instanceRef) {
      const lease = held.get(instanceRef);
      if (!lease) return;
      held.delete(instanceRef);
      await client
        .closeRemoteAdb(lease.controlSessionId)
        .catch(() => undefined);
      await client.releaseControl(lease.controlSessionId);
    },

    heldLeases: () => [...held.values()],

    async releaseAll() {
      for (const lease of [...held.values()]) {
        held.delete(lease.instanceId);
        await client
          .closeRemoteAdb(lease.controlSessionId)
          .catch(() => undefined);
        await client
          .releaseControl(lease.controlSessionId)
          .catch(() => undefined);
      }
    },
  };
}
