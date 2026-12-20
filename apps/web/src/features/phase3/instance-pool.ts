import type { PoolInstance } from "@redroid/shared";

import i18n from "@/i18n";

export type PoolFilterStatus =
  "all" | "available" | "active" | "occupied" | "unavailable";

export interface PoolFilters {
  query: string;
  status: PoolFilterStatus;
  groupId: string;
}

export function poolBusinessState(item: PoolInstance, isOwnSession = false) {
  if (isOwnSession)
    return {
      label: i18n.t("pool.state.active"),
      tone: "active",
      detail: i18n.t("pool.state.activeDetail"),
      filterStatus: "active" as const,
    };
  if (item.activeControlSessionId)
    return {
      label: i18n.t("pool.state.occupied"),
      tone: "unknown",
      detail: item.stf.ownerLabel
        ? i18n.t("pool.state.occupiedBy", { owner: item.stf.ownerLabel })
        : i18n.t("pool.state.occupiedDetail"),
      filterStatus: "occupied" as const,
    };
  if (item.access.controllable)
    return {
      label: i18n.t("pool.state.available"),
      tone: "available",
      detail: i18n.t("pool.state.availableDetail"),
      filterStatus: "available" as const,
    };
  if (
    item.controller.health === "unhealthy" ||
    item.controller.observed === "error"
  )
    return {
      label: i18n.t("pool.state.attention"),
      tone: "error",
      detail: i18n.t("pool.state.attentionDetail"),
      filterStatus: "unavailable" as const,
    };
  return {
    label: i18n.t("pool.state.unavailable"),
    tone: "unknown",
    detail: item.access.reason ?? i18n.t("pool.state.unavailableDetail"),
    filterStatus: "unavailable" as const,
  };
}

export function filterPoolInstances(
  instances: readonly PoolInstance[],
  ownInstanceIds: ReadonlySet<string>,
  filters: PoolFilters,
): PoolInstance[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return instances.filter((item) => {
    const state = poolBusinessState(item, ownInstanceIds.has(item.id));
    if (filters.status !== "all" && state.filterStatus !== filters.status)
      return false;
    if (filters.groupId === "ungrouped" && item.groups.length > 0) return false;
    if (
      filters.groupId !== "all" &&
      filters.groupId !== "ungrouped" &&
      !item.groups.some((group) => group.id === filters.groupId)
    )
      return false;
    if (!query) return true;
    return [
      item.displayName,
      item.id,
      item.androidRelease ? `Android ${item.androidRelease}` : "",
      item.apiLevel === null ? "" : `API ${item.apiLevel}`,
      item.stf.serial ?? "",
      ...item.groups.flatMap((group) => [group.name, group.id]),
    ].some((value) => value.toLocaleLowerCase().includes(query));
  });
}

export function poolGroupOptions(instances: readonly PoolInstance[]) {
  return [
    ...new Map(
      instances
        .flatMap((item) => item.groups)
        .map((group) => [group.id, group]),
    ).values(),
  ].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
}

/**
 * The order both the device list and the ADB list present devices in.
 *
 * Sorting was inlined in the pool page, so the ADB page — built from the same
 * query — showed the same devices in a different order, and an operator moving
 * between the two had to re-find the row they were looking at. Priority puts
 * what you are already using first, then what you could use, then what is
 * merely healthy; ties keep the API's order, and `Array.prototype.sort` is
 * stable, so two lists filtered differently still agree on relative order.
 */
export function poolPriority(item: PoolInstance): number {
  if (item.activeControlSessionId) return 0;
  if (item.access.controllable) return 1;
  if (
    item.controller.observed === "available" &&
    item.controller.health === "healthy"
  )
    return 2;
  return 3;
}

export const comparePoolInstances = (
  left: PoolInstance,
  right: PoolInstance,
): number => poolPriority(left) - poolPriority(right);

export function togglePoolSelection(
  selected: ReadonlySet<string>,
  instanceId: string,
): Set<string> {
  const next = new Set(selected);
  if (next.has(instanceId)) next.delete(instanceId);
  else next.add(instanceId);
  return next;
}

export function setPoolSelection(
  visibleIds: readonly string[],
  checked: boolean,
): Set<string> {
  return checked ? new Set(visibleIds) : new Set();
}
