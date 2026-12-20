import { PERMISSIONS, type PermissionCode } from "@redroid/shared";
import type { PoolInstance, RemoteAdbList } from "@redroid/shared";

import {
  comparePoolInstances,
  poolBusinessState,
} from "../phase3/instance-pool";

export type OverviewCounts = {
  /** Devices this operator could connect to right now. */
  available: number;
  /** Devices someone is on, including this operator. */
  inUse: number;
  /** Devices this operator holds a live session for. */
  mine: number;
  /** Devices that exist but cannot be used: preparing, unhealthy, restricted. */
  unavailable: number;
};

export function overviewCounts(
  pool: readonly PoolInstance[],
  ownInstanceIds: ReadonlySet<string>,
): OverviewCounts {
  const counts: OverviewCounts = {
    available: 0,
    inUse: 0,
    mine: 0,
    unavailable: 0,
  };
  for (const item of pool) {
    const own = ownInstanceIds.has(item.id);
    const state = poolBusinessState(item, own);
    if (own) counts.mine += 1;
    if (state.filterStatus === "available") counts.available += 1;
    else if (
      state.filterStatus === "active" ||
      state.filterStatus === "occupied"
    )
      counts.inUse += 1;
    else counts.unavailable += 1;
  }
  return counts;
}

/**
 * The devices worth putting on the landing page: what you are already using
 * first, then what you could use. The full list, with search and filters,
 * stays on 云手机管理 - this is the shortcut, not a replacement.
 */
export function overviewDevices(
  pool: readonly PoolInstance[],
  ownInstanceIds: ReadonlySet<string>,
  limit = 6,
): PoolInstance[] {
  return [...pool]
    .sort((left, right) => {
      const leftOwn = ownInstanceIds.has(left.id) ? 0 : 1;
      const rightOwn = ownInstanceIds.has(right.id) ? 0 : 1;
      if (leftOwn !== rightOwn) return leftOwn - rightOwn;
      return comparePoolInstances(left, right);
    })
    .slice(0, limit);
}

export type AdbEndpointRow = RemoteAdbList["endpoints"][number] & {
  /** Whole minutes left, or null when the endpoint carries no expiry. */
  minutesLeft: number | null;
  expired: boolean;
};

/**
 * Endpoints closest to expiring first: an endpoint with minutes left is the
 * one an operator has to decide about, and an expired row still has to be
 * visible, because `adb connect` against it fails without saying why.
 */
export function adbEndpointRows(
  list: RemoteAdbList | undefined,
  now: Date,
): AdbEndpointRow[] {
  return [...(list?.endpoints ?? [])]
    .map((endpoint) => {
      if (!endpoint.expiresAt)
        return { ...endpoint, minutesLeft: null, expired: false };
      const remaining = new Date(endpoint.expiresAt).getTime() - now.getTime();
      return {
        ...endpoint,
        minutesLeft: Math.max(0, Math.floor(remaining / 60_000)),
        expired: remaining <= 0,
      };
    })
    .sort((left, right) => {
      if (left.minutesLeft === null) return 1;
      if (right.minutesLeft === null) return -1;
      return left.minutesLeft - right.minutesLeft;
    });
}

export type QuickLink = {
  path: string;
  labelKey: string;
  descriptionKey: string;
  permission: PermissionCode | null;
};

const QUICK_LINKS: readonly QuickLink[] = [
  {
    path: "/cloud/instances/new",
    labelKey: "overview.links.newDevice",
    descriptionKey: "overview.links.newDeviceDesc",
    permission: PERMISSIONS.CLOUD_INSTANCE_CREATE,
  },
  {
    path: "/cloud/pool",
    labelKey: "overview.links.pool",
    descriptionKey: "overview.links.poolDesc",
    permission: PERMISSIONS.CLOUD_INSTANCE_LIST,
  },
  {
    path: "/cloud/adb",
    labelKey: "overview.links.adb",
    descriptionKey: "overview.links.adbDesc",
    permission: PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
  },
  {
    path: "/cloud/instances",
    labelKey: "overview.links.instances",
    descriptionKey: "overview.links.instancesDesc",
    permission: PERMISSIONS.CLOUD_INSTANCE_LIST,
  },
  {
    path: "/resources/images",
    labelKey: "overview.links.images",
    descriptionKey: "overview.links.imagesDesc",
    permission: PERMISSIONS.CATALOG_IMAGE_LIST,
  },
  {
    path: "/resources/specs",
    labelKey: "overview.links.specs",
    descriptionKey: "overview.links.specsDesc",
    permission: PERMISSIONS.CATALOG_SPEC_LIST,
  },
  {
    path: "/resources/networks",
    labelKey: "overview.links.networks",
    descriptionKey: "overview.links.networksDesc",
    permission: PERMISSIONS.CATALOG_NETWORK_LIST,
  },
  {
    path: "/ops/tasks",
    labelKey: "overview.links.tasks",
    descriptionKey: "overview.links.tasksDesc",
    permission: PERMISSIONS.OPS_OPERATION_LIST,
  },
];

export function quickLinks(
  permissions: readonly PermissionCode[],
): QuickLink[] {
  return QUICK_LINKS.filter(
    (link) => !link.permission || permissions.includes(link.permission),
  );
}
