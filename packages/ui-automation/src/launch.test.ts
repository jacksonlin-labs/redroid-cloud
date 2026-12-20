import { describe, expect, it } from "vitest";

import {
  amStartCommand,
  launchApp,
  launchFailure,
  parseLauncherComponent,
} from "./launch.js";

// Real output from the LAN A14 instance (2026-09-24).
const RESOLVED =
  "priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false\ncom.android.settings/.Settings\n";
const STARTED = [
  "Starting: Intent { cmp=com.android.settings/.Settings }",
  "Status: ok",
  "LaunchState: WARM",
  "Activity: com.android.settings/.homepage.SettingsHomepageActivity",
  "TotalTime: 30",
  "WaitTime: 32",
  "Complete",
].join("\n");

describe("launching an app for real", () => {
  it("takes the launcher component from resolve-activity", () => {
    expect(parseLauncherComponent(RESOLVED, "com.android.settings")).toBe(
      "com.android.settings/.Settings",
    );
    expect(
      parseLauncherComponent("No activity found\n", "com.android.settings"),
    ).toBeNull();
    // A component of another package is not this app's launcher.
    expect(
      parseLauncherComponent(
        "com.android.launcher3/.Launcher",
        "com.android.settings",
      ),
    ).toBeNull();
  });

  it("accepts Status: ok and the already-on-top warning, and reports anything else", () => {
    expect(launchFailure(STARTED)).toBeNull();
    expect(
      launchFailure(
        "Warning: Activity not started, intent has been delivered to currently running top-most instance.\nStatus: ok",
      ),
    ).toBeNull();
    expect(
      launchFailure(
        "Starting: Intent { cmp=x/.Y }\nError: Activity class {x/x.Y} does not exist.",
      ),
    ).toBe("Error: Activity class {x/x.Y} does not exist.");
    expect(launchFailure("Events injected: 1")).toMatch(/^设备未确认启动结果/);
  });

  it("quotes the component so an inner class name survives the shell", () => {
    expect(amStartCommand("com.example/.Main$Alias")).toBe(
      "am start -W -n 'com.example/.Main$Alias' 2>&1",
    );
    expect(() => amStartCommand("com.example/.Main'; rm -rf /")).toThrow();
  });

  it("clears the task on request so the app opens on its root screen", () => {
    // LAN: a plain am start resumed Settings on Network & internet; with the
    // flag it opened the homepage and kept the process (LaunchState: WARM).
    expect(
      amStartCommand("com.android.settings/.Settings", { clearTask: true }),
    ).toBe(
      "am start -W --activity-clear-task -n 'com.android.settings/.Settings' 2>&1",
    );
  });

  it("resolves then starts, and throws with the device's reason", async () => {
    const commands: string[] = [];
    await expect(
      launchApp(async (command) => {
        commands.push(command);
        return {
          stdout: command.startsWith("cmd package") ? RESOLVED : STARTED,
        };
      }, "com.android.settings"),
    ).resolves.toEqual({ component: "com.android.settings/.Settings" });
    expect(commands).toEqual([
      "cmd package resolve-activity --brief -c android.intent.category.LAUNCHER com.android.settings",
      "am start -W -n 'com.android.settings/.Settings' 2>&1",
    ]);
    await expect(
      launchApp(async () => ({ stdout: "No activity found" }), "com.a.b"),
    ).rejects.toThrow("com.a.b 没有可启动的 Activity");
    await expect(
      launchApp(async () => ({ stdout: "" }), "bad name; id"),
    ).rejects.toThrow();
  });
});
