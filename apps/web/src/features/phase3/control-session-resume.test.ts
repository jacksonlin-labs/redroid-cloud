import { describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { resumeControlSession } from "./control-session-resume.js";

const session = { id: "session-1", instanceId: "instance-1" };
const ownedElsewhere = Object.assign(new Error("控制会话不可用"), {
  code: "CONTROL_SESSION_NOT_ACTIVE",
});
const acquired = {
  id: "session-2",
  capabilities: { dataPlane: "redroid-control-v1" },
};

describe("resumeControlSession", () => {
  it("keeps the existing session when this browser can still open it", async () => {
    const release = vi.fn();
    const acquire = vi.fn();

    const result = await resumeControlSession(session, {
      openWorkspace: async () => ({}),
      release,
      acquire,
    });

    expect(result).toEqual({ sessionId: "session-1", tookOver: false });
    expect(release).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });

  it("ends the session held by another browser and acquires a fresh one", async () => {
    const order: string[] = [];

    const result = await resumeControlSession(session, {
      openWorkspace: () => Promise.reject(ownedElsewhere),
      release: async (sessionId) => {
        order.push(`release:${sessionId}`);
      },
      acquire: async (instanceId) => {
        order.push(`acquire:${instanceId}`);
        return acquired;
      },
    });

    expect(result).toEqual({ sessionId: "session-2", tookOver: true });
    expect(order).toEqual(["release:session-1", "acquire:instance-1"]);
  });

  it("surfaces failures that releasing the session would not fix", async () => {
    const release = vi.fn();

    await expect(
      resumeControlSession(session, {
        openWorkspace: () =>
          Promise.reject(
            Object.assign(new Error("控制目标绑定不可用"), {
              code: "TARGET_MISMATCH",
            }),
          ),
        release,
        acquire: vi.fn(),
      }),
    ).rejects.toThrow("控制目标绑定不可用");
    expect(release).not.toHaveBeenCalled();
  });

  it("refuses to navigate when the new session has no data plane", async () => {
    await expect(
      resumeControlSession(session, {
        openWorkspace: () => Promise.reject(ownedElsewhere),
        release: async () => {},
        acquire: async () => ({
          id: "session-3",
          capabilities: { dataPlane: "phase4-pending" },
        }),
      }),
    ).rejects.toThrow(i18n.t("overview.workspaceDisabled"));
  });
});
