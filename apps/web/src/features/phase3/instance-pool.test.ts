import { describe, expect, it } from "vitest";

import type { PoolInstance } from "@redroid/shared";

import {
  comparePoolInstances,
  filterPoolInstances,
  poolBusinessState,
  poolGroupOptions,
  setPoolSelection,
  togglePoolSelection,
} from "./instance-pool.js";

const instance = (
  overrides: Partial<PoolInstance> & Pick<PoolInstance, "id" | "displayName">,
): PoolInstance => {
  const { id, displayName, ...rest } = overrides;
  return {
    id,
    displayName,
    androidRelease: "14",
    apiLevel: 34,
    controller: {
      desired: "running",
      observed: "available",
      health: "healthy",
      publication: "published",
      observedAt: "2026-08-20T04:00:00.000Z",
    },
    stf: {
      serial: "127.0.0.1:56001",
      present: true,
      ready: true,
      using: false,
      ownerLabel: null,
      observedAt: "2026-08-20T04:00:00.000Z",
      freshness: "fresh",
    },
    access: { visible: true, controllable: true, reason: null },
    groups: [],
    bookings: [],
    activeControlSessionId: null,
    ...rest,
  };
};

describe("device pool filters", () => {
  const available = instance({
    id: "ins-available",
    displayName: "Android 14 Pilot",
    groups: [{ id: "group-dev", name: "研发组" }],
  });
  const active = instance({
    id: "ins-active",
    displayName: "Android 8.1 验证",
    androidRelease: "8.1",
    apiLevel: 27,
    stf: {
      ...available.stf,
      serial: "127.0.0.1:56002",
      using: true,
      ownerLabel: "admin",
    },
    access: { visible: true, controllable: false, reason: "设备已被占用" },
    groups: [{ id: "group-qa", name: "测试组" }],
    activeControlSessionId: "00000000-0000-4000-8000-000000000003",
  });

  it("searches device identity, Android version, serial, and group name", () => {
    const pool = [available, active];
    expect(
      filterPoolInstances(pool, new Set(), {
        query: "8.1",
        status: "all",
        groupId: "all",
      }).map((item) => item.id),
    ).toEqual(["ins-active"]);
    expect(
      filterPoolInstances(pool, new Set(), {
        query: "56001",
        status: "all",
        groupId: "all",
      }).map((item) => item.id),
    ).toEqual(["ins-available"]);
    expect(
      filterPoolInstances(pool, new Set(), {
        query: "测试组",
        status: "all",
        groupId: "all",
      }).map((item) => item.id),
    ).toEqual(["ins-active"]);
  });

  it("combines status and group filters without treating another user's session as own", () => {
    const pool = [available, active];
    expect(
      filterPoolInstances(pool, new Set([active.id]), {
        query: "",
        status: "active",
        groupId: "group-qa",
      }).map((item) => item.id),
    ).toEqual(["ins-active"]);
    expect(poolBusinessState(active, false).filterStatus).toBe("occupied");
    expect(poolBusinessState(active, true).filterStatus).toBe("active");
    expect(
      filterPoolInstances(pool, new Set(), {
        query: "",
        status: "all",
        groupId: "ungrouped",
      }),
    ).toEqual([]);
  });

  it("deduplicates and sorts group options", () => {
    expect(poolGroupOptions([active, available, available])).toEqual([
      { id: "group-qa", name: "测试组" },
      { id: "group-dev", name: "研发组" },
    ]);
  });
});

describe("comparePoolInstances", () => {
  it("puts what you are using first, then what you can use, then the rest", () => {
    const mine = instance({
      id: "mine",
      displayName: "我在用的",
      activeControlSessionId: "sess-1",
    });
    const free = instance({ id: "free", displayName: "空闲" });
    const healthy = instance({
      id: "healthy",
      displayName: "被别人占用",
      access: { visible: true, controllable: false, reason: "设备已被占用" },
    });
    const down = instance({
      id: "down",
      displayName: "不可用",
      access: { visible: true, controllable: false, reason: "设备未就绪" },
      controller: {
        desired: "running",
        observed: "degraded",
        health: "unhealthy",
        publication: "published",
        observedAt: "2026-08-20T04:00:00.000Z",
      },
    });
    expect(
      [down, healthy, free, mine].sort(comparePoolInstances).map((i) => i.id),
    ).toEqual(["mine", "free", "healthy", "down"]);
  });

  it("is stable, so two differently filtered lists still agree on order", () => {
    // 设备管理 shows only available devices and ADB 连接 shows every published
    // one; both start from the same query, so equal-priority ties have to keep
    // the source order or the same device lands in a different place on each.
    const first = instance({ id: "a", displayName: "A" });
    const second = instance({ id: "b", displayName: "B" });
    const third = instance({ id: "c", displayName: "C" });
    const all = [first, second, third];
    expect(
      all
        .slice()
        .sort(comparePoolInstances)
        .map((i) => i.id),
    ).toEqual(["a", "b", "c"]);
    expect(
      all
        .filter((i) => i.id !== "b")
        .sort(comparePoolInstances)
        .map((i) => i.id),
    ).toEqual(["a", "c"]);
  });
});

describe("pool multi-select", () => {
  it("toggles ids independently and select-all applies to the visible page", () => {
    expect([...togglePoolSelection(new Set(["a"]), "b")].sort()).toEqual([
      "a",
      "b",
    ]);
    expect([...togglePoolSelection(new Set(["a", "b"]), "a")]).toEqual(["b"]);
    expect([...setPoolSelection(["a", "b", "c"], true)]).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect([...setPoolSelection(["a", "b", "c"], false)]).toEqual([]);
  });
});
