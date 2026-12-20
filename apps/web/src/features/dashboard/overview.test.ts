import { PERMISSIONS, type PoolInstance } from "@redroid/shared";
import { describe, expect, it } from "vitest";

import {
  adbEndpointRows,
  overviewCounts,
  overviewDevices,
  quickLinks,
} from "./overview.js";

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
      observedAt: "2026-09-18T04:00:00.000Z",
    },
    stf: {
      serial: "127.0.0.1:56001",
      present: true,
      ready: true,
      using: false,
      ownerLabel: null,
      observedAt: "2026-09-18T04:00:00.000Z",
      freshness: "fresh",
    },
    access: { visible: true, controllable: true, reason: null },
    groups: [],
    bookings: [],
    activeControlSessionId: null,
    ...rest,
  };
};

const free = instance({ id: "ins-free", displayName: "空闲机" });
const mine = instance({
  id: "ins-mine",
  displayName: "我的机器",
  activeControlSessionId: "session-1",
});
const others = instance({
  id: "ins-others",
  displayName: "他人占用",
  activeControlSessionId: "session-2",
  access: { visible: true, controllable: false, reason: "设备已被占用" },
  stf: { ...free.stf, using: true, ownerLabel: "tester" },
});
const broken = instance({
  id: "ins-broken",
  displayName: "异常机",
  access: { visible: true, controllable: false, reason: "设备运行异常" },
  controller: { ...free.controller, observed: "error", health: "unhealthy" },
});

describe("overview counts", () => {
  it("separates what can be used from what is taken and what is broken", () => {
    expect(
      overviewCounts([free, mine, others, broken], new Set(["ins-mine"])),
    ).toEqual({ available: 1, inUse: 2, mine: 1, unavailable: 1 });
  });

  it("counts a device this operator holds as in use, not as available", () => {
    expect(overviewCounts([mine], new Set(["ins-mine"]))).toMatchObject({
      available: 0,
      inUse: 1,
      mine: 1,
    });
  });
});

describe("overview device shortlist", () => {
  it("puts the operator's own device first, then what is connectable", () => {
    const rows = overviewDevices(
      [broken, others, free, mine],
      new Set(["ins-mine"]),
    );
    expect(rows.map((row) => row.id)).toEqual([
      "ins-mine",
      "ins-others",
      "ins-free",
      "ins-broken",
    ]);
  });

  it("keeps the landing page short", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      instance({ id: `ins-${index}`, displayName: `设备 ${index}` }),
    );
    expect(overviewDevices(many, new Set(), 6)).toHaveLength(6);
  });
});

describe("adb endpoint rows", () => {
  const now = new Date("2026-09-18T04:00:00.000Z");
  const endpoint = (
    serial: string,
    expiresAt: string | null,
  ): { [key: string]: unknown } => ({
    sessionId: "00000000-0000-4000-8000-000000000001",
    instanceId: `ins-${serial}`,
    serial,
    endpoint: `192.168.10.144:${serial}`,
    ownerRef: null,
    observedAt: "2026-09-18T03:00:00.000Z",
    openedAt: "2026-09-18T03:00:00.000Z",
    expiresAt,
  });

  it("orders by what expires first and reports whole minutes left", () => {
    const rows = adbEndpointRows(
      {
        endpoints: [
          endpoint("7401", "2026-09-18T04:30:00.000Z"),
          endpoint("7402", "2026-09-18T04:05:30.000Z"),
          endpoint("7403", null),
        ],
      } as never,
      now,
    );
    expect(rows.map((row) => row.serial)).toEqual(["7402", "7401", "7403"]);
    expect(rows[0]?.minutesLeft).toBe(5);
    expect(rows[2]?.minutesLeft).toBeNull();
  });

  it("keeps an expired endpoint visible rather than dropping it", () => {
    const rows = adbEndpointRows(
      { endpoints: [endpoint("7404", "2026-09-18T03:59:00.000Z")] } as never,
      now,
    );
    expect(rows[0]).toMatchObject({ expired: true, minutesLeft: 0 });
  });

  it("survives a response that has not arrived yet", () => {
    expect(adbEndpointRows(undefined, now)).toEqual([]);
  });
});

describe("quick links", () => {
  it("only offers destinations the account may open", () => {
    const links = quickLinks([
      PERMISSIONS.CLOUD_INSTANCE_LIST,
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    ]);
    expect(links.map((link) => link.path)).toEqual([
      "/cloud/pool",
      "/cloud/adb",
      "/cloud/instances",
    ]);
  });

  it("gives an account with nothing granted an empty grid, not a broken one", () => {
    expect(quickLinks([])).toEqual([]);
  });
});
