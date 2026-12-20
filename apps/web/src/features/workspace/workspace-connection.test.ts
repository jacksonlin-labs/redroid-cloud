import { beforeAll, describe, expect, it } from "vitest";

import i18n from "@/i18n";
import { workspaceEn, workspaceZh } from "@/locales/workspace";
import {
  shouldReconnectWorkspaceSocket,
  workspaceCloseReason,
} from "./workspace-connection.js";

beforeAll(() => {
  i18n.addResourceBundle("zh-CN", "translation", workspaceZh, true, true);
  i18n.addResourceBundle("en", "translation", workspaceEn, true, true);
});

describe("workspace socket reconnection", () => {
  const active = { id: "active" };
  const replaced = { id: "replaced" };

  it("only reconnects the socket that is still the active one", () => {
    expect(shouldReconnectWorkspaceSocket(active, replaced, false)).toBe(false);
    expect(shouldReconnectWorkspaceSocket(active, active, false)).toBe(true);
    expect(shouldReconnectWorkspaceSocket(active, active, true)).toBe(false);
  });

  it("stops reconnecting once another window has taken the session over", () => {
    // The bridge keeps one client per control session. If both windows
    // reconnect after being evicted they replace each other forever, which is
    // exactly the loop this guard exists to break.
    expect(shouldReconnectWorkspaceSocket(active, active, false, 4009)).toBe(
      false,
    );
  });

  it("stops reconnecting once authorization is gone", () => {
    expect(shouldReconnectWorkspaceSocket(active, active, false, 4003)).toBe(
      false,
    );
  });

  it("still recovers from transient bridge and worker failures", () => {
    for (const code of [1006, 4008, 4011, 4013])
      expect(shouldReconnectWorkspaceSocket(active, active, false, code)).toBe(
        true,
      );
  });

  it("explains a terminal close so the UI does not look stalled", () => {
    expect(workspaceCloseReason(4009)).toContain("接管");
    expect(workspaceCloseReason(4003)).toContain("授权");
    expect(workspaceCloseReason(4011)).toBeNull();
  });
});

describe("two windows on one control session", () => {
  /**
   * Models the bridge's single-client rule together with the client's
   * reconnect policy. Before the close code was taken into account this
   * converged on nothing: each eviction triggered a reconnect that evicted the
   * other side, forever.
   */
  const simulate = (closeCodeAware: boolean) => {
    type Window = { name: string; socket: object | null; gaveUp: boolean };
    const windows: Window[] = [
      { name: "stale", socket: null, gaveUp: false },
      { name: "fresh", socket: null, gaveUp: false },
    ];
    // Held in an object so narrowing does not collapse it to `null`.
    const bridge: { owner: Window | null } = { owner: null };
    let evictions = 0;
    let steps = 0;

    const close = (target: Window, code: number) => {
      const closed = target.socket;
      if (!closed) return;
      const reconnect = shouldReconnectWorkspaceSocket(
        target.socket,
        closed,
        false,
        closeCodeAware ? code : 0,
      );
      target.socket = null;
      if (reconnect) connect(target);
      else target.gaveUp = true;
    };

    const connect = (target: Window) => {
      steps += 1;
      if (steps > 100) return; // the unguarded model never settles
      target.socket = {};
      const evicted = bridge.owner;
      bridge.owner = target;
      if (evicted && evicted !== target) {
        evictions += 1;
        close(evicted, 4009);
      }
    };

    connect(windows[0]!);
    connect(windows[1]!);
    return { owner: bridge.owner, evictions, steps, windows };
  };

  it("settles on the window that connected last", () => {
    const result = simulate(true);

    expect(result.evictions).toBe(1);
    expect(result.owner?.name).toBe("fresh");
    expect(result.windows.find((w) => w.name === "stale")?.gaveUp).toBe(true);
  });

  it("never settled before the close code was taken into account", () => {
    expect(simulate(false).steps).toBeGreaterThan(100);
  });
});
