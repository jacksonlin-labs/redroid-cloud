// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PERMISSIONS, type AuthContext, type LicenseStatus } from "@redroid/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../i18n.js";
import { LicensePage } from "./license-page.js";

const deploymentId = "11111111-1111-4111-8111-111111111111";

const status: LicenseStatus = {
  state: "valid",
  deploymentId,
  license: null,
  usage: { instances: 1, mobileDevices: 0 },
  effectiveLimits: { maxInstances: 5, maxMobileDevices: 3 },
  effectiveFeatures: ["mobile"],
};

function context(permissions: AuthContext["profile"]["permissions"]): AuthContext {
  return {
    profile: {
      id: "00000000-0000-4000-8000-000000000001",
      username: "admin",
      email: "admin@local.invalid",
      nickname: "管理员",
      status: "active",
      roles: ["super_admin"],
      permissions,
      authzVersion: 1,
    },
    session: {
      id: "00000000-0000-4000-8000-000000000010",
      state: "active",
      createdAt: "2026-04-02T00:00:00.000Z",
      lastSeenAt: "2026-04-02T00:00:00.000Z",
      idleExpiresAt: "2026-04-02T01:00:00.000Z",
      absoluteExpiresAt: "2026-04-02T08:00:00.000Z",
      authzVersion: 1,
      recentAuthenticationAt: "2026-04-02T00:00:00.000Z",
      passwordChangeRequired: false,
    },
    csrfToken: "preview-csrf-token-preview-csrf-token-preview-0000",
    navigation: [],
  };
}

async function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { container, root };
}

describe("license page", () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    root = null;
  });

  it("hides the import button without system:license:manage and copies the deployment id", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const rendered = await render(
      <LicensePage
        context={context([PERMISSIONS.SYSTEM_LICENSE_VIEW])}
        load={async () => status}
      />,
    );
    root = rendered.root;
    expect(rendered.container.textContent).toContain(deploymentId);
    expect(rendered.container.querySelector("button")).not.toBeNull();
    const importButton = [...rendered.container.querySelectorAll("button")].find(
      (button) => button.textContent === "导入授权",
    );
    expect(importButton).toBeUndefined();
    const copy = [...rendered.container.querySelectorAll("button")].find(
      (button) => button.textContent === "复制",
    );
    expect(copy).toBeTruthy();
    await act(async () => {
      copy?.click();
    });
    expect(writeText).toHaveBeenCalledWith(deploymentId);
  });
});
