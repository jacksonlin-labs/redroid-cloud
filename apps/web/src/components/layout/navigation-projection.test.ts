import type { NavigationItem } from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { projectNavigation } from "./navigation-projection.js";

const item = (
  id: string,
  path: string | null,
  children: NavigationItem[] = [],
): NavigationItem => ({
  id,
  type: path ? "page" : "group",
  nameKey: `nav.${id}`,
  path,
  icon: null,
  permissionCode: null,
  activeMatch: null,
  children,
});

describe("Controller navigation projection", () => {
  it("groups authorized pages by business job and hides contextual ledgers", () => {
    const navigation = [
      item("dashboard", "/"),
      item("apiTokens", "/account/api-tokens"),
      item("platformSettings", "/system/settings"),
      item("helpVersion", "/help"),
      item("resources", null, [
        item("versions", "/resources/versions"),
        item("images", "/resources/images"),
        item("specs", "/resources/specs"),
        item("networks", "/resources/networks"),
      ]),
      item("tasks", "/ops/tasks"),
      item("pool", "/cloud/pool"),
      item("adbConnections", "/cloud/adb"),
      item("automationScripts", "/automation/scripts"),
      item("automationJobs", "/automation/jobs"),
      item("automationSchedules", "/automation/schedules"),
      item("agentRuns", "/automation/agent-runs"),
      item("instances", "/cloud/instances"),
      item("sessions", "/control/sessions"),
    ];

    const projected = projectNavigation(navigation);
    const paths = projected.flatMap((entry) => [
      entry.path,
      ...entry.children.map((child) => child.path),
    ]);

    expect(projected.map((entry) => entry.nameKey)).toEqual([
      "nav.dashboard",
      "nav.deviceUse",
      "nav.automation",
      "nav.resourceManagement",
    ]);
    expect(paths).toContain("/cloud/pool");
    expect(paths).toContain("/cloud/instances");
    expect(
      projected
        .find((entry) => entry.nameKey === "nav.automation")
        ?.children.map((child) => child.path),
    ).toEqual([
      "/automation/scripts",
      "/automation/jobs",
      "/automation/schedules",
      "/automation/agent-runs",
    ]);
    // ADB connections belong to the cloud-phone job, not the account or
    // system-administration menus: endpoints, the keys that authenticate them
    // and the settings that govern them are one page.
    expect(
      projected
        .find((entry) => entry.nameKey === "nav.deviceUse")
        ?.children.map((child) => child.path),
    ).toEqual(["/cloud/pool", "/cloud/adb"]);
    expect(paths).not.toContain("/resources/versions");
    expect(paths).toContain("/resources/images");
    expect(paths).toContain("/resources/specs");
    expect(paths).toContain("/resources/networks");
    expect(paths).not.toContain("/ops/tasks");
    expect(paths).not.toContain("/control/sessions");
    expect(paths).not.toContain("/account/api-tokens");
    expect(paths).not.toContain("/account/adb-keys");
    expect(paths).not.toContain("/system/settings");
    expect(paths).not.toContain("/help");
  });
});
