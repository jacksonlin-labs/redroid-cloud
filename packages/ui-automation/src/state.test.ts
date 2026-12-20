import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  parseForegroundApp,
  parseLastToast,
  parseNotifications,
  parseScreenState,
  UiDriver,
} from "./index.js";

const readFixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

const a13Activity = readFixture("dumpsys-activity-a13.txt");
const a14Activity = readFixture("dumpsys-activity-a14.txt");
const windowA13 = readFixture("dumpsys-window-a13.txt");
const windowA14 = readFixture("dumpsys-window-a14.txt");
const windowOff = readFixture("dumpsys-window-off.txt");
const notifications = readFixture("dumpsys-notification.txt");
const notificationsA14 = readFixture("dumpsys-notification-a14.txt");

const LAUNCHER = {
  packageName: "com.android.launcher3",
  activity: "com.android.launcher3.uioverrides.QuickstepLauncher",
};

describe("parseForegroundApp", () => {
  it("reads package and activity from an Android 13 activities dump", () => {
    expect(parseForegroundApp(a13Activity)).toEqual(LAUNCHER);
  });

  it("reads package and activity from an Android 14 activities dump", () => {
    expect(parseForegroundApp(a14Activity)).toEqual(LAUNCHER);
  });

  it("returns null when nothing is resumed", () => {
    expect(parseForegroundApp("ACTIVITY MANAGER ACTIVITIES\n")).toBeNull();
  });
});

describe("parseScreenState", () => {
  it("reads an awake unlocked Android 13 window dump", () => {
    expect(parseScreenState(windowA13)).toEqual({
      screenOn: true,
      locked: false,
    });
  });

  it("reads an awake unlocked Android 14 window dump", () => {
    expect(parseScreenState(windowA14)).toEqual({
      screenOn: true,
      locked: false,
    });
  });

  it("reads a screen-off dump as off and unlocked", () => {
    expect(parseScreenState(windowOff)).toEqual({
      screenOn: false,
      locked: false,
    });
  });

  it("does not treat showingAndNotOccluded as locked while showing is false", () => {
    expect(
      parseScreenState(
        "showing=false\nshowingAndNotOccluded=true\nmScreenOnFully=true\n",
      ),
    ).toEqual({ screenOn: true, locked: false });
  });

  it("locks when the keyguard is showing", () => {
    expect(
      parseScreenState("mKeyguardShowing=true\nmWakefulness=Awake\n"),
    ).toEqual({ screenOn: true, locked: true });
  });
});

describe("parseNotifications", () => {
  it("keeps package, key, title and text from an Android 13 --noredact dump", () => {
    expect(parseNotifications(notifications)).toEqual([
      {
        packageName: "android",
        key: "0|android|203105544|null|1000",
        title: "",
        text: "",
      },
      {
        packageName: "android",
        key: "0|android|203105545|null|1000",
        title: "An app is still active",
        text: "STFService might affect battery life. Tap to review active apps.",
      },
      {
        packageName: "com.google.android.googlequicksearchbox",
        key: "0|com.google.android.googlequicksearchbox|131074|s|10053",
        title: "New! Try the Google Assistant",
        text: "Ask it questions & tell it to do things",
      },
    ]);
  });

  it("unwraps SpannableString titles in an Android 14 dump", () => {
    const list = parseNotifications(notificationsA14);
    expect(list).toHaveLength(7);
    expect(list[0]).toMatchObject({
      packageName: "com.google.android.youtube",
      title: "Deliciuz Jaipur",
    });
    expect(list[1]).toMatchObject({
      packageName: "com.twitter.android",
      title: "You’re almost done",
      text: "Finish setting up your account on X",
    });
  });
});

describe("parseLastToast", () => {
  it("returns null when the device dump has no ToastRecord", () => {
    expect(parseLastToast(notifications)).toBeNull();
    expect(parseLastToast(notificationsA14)).toBeNull();
  });

  it("reads the latest ToastRecord package and message", () => {
    expect(
      parseLastToast(
        "ToastRecord{0xb00 pkg=com.android.settings callback=android.app.ITransientNotification$Stub$Proxy@1a2b duration=SHORT}\n    message=已连接到 WLAN\n",
      ),
    ).toEqual({
      packageName: "com.android.settings",
      text: "已连接到 WLAN",
    });
  });
});

describe("UiDriver device state", () => {
  const shell = (outputs: Record<string, string>) => {
    const commands: string[] = [];
    return {
      commands,
      device: {
        shell: async (_endpoint: string, command: string) => {
          commands.push(command);
          const stdout = outputs[command];
          if (stdout === undefined) {
            throw new Error(`unexpected command ${command}`);
          }
          return { stdout, exitCode: 0 };
        },
      },
    };
  };

  it("foregroundApp shells dumpsys activity activities", async () => {
    const fake = shell({ "dumpsys activity activities": a13Activity });
    const app = await new UiDriver(
      fake.device,
      "127.0.0.1:5555",
    ).foregroundApp();
    expect(fake.commands).toEqual(["dumpsys activity activities"]);
    expect(app?.packageName).toBe("com.android.launcher3");
  });

  it("uiState shells dumpsys window", async () => {
    const fake = shell({ "dumpsys window": windowOff });
    const state = await new UiDriver(fake.device, "127.0.0.1:5555").uiState();
    expect(fake.commands).toEqual(["dumpsys window"]);
    expect(state.screenOn).toBe(false);
    expect(state.locked).toBe(false);
  });

  it("notifications shells dumpsys notification --noredact", async () => {
    const fake = shell({ "dumpsys notification --noredact": notifications });
    const list = await new UiDriver(
      fake.device,
      "127.0.0.1:5555",
    ).notifications();
    expect(fake.commands).toEqual(["dumpsys notification --noredact"]);
    expect(list).toHaveLength(3);
  });
});
