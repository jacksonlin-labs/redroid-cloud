import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { UiDriver } from "./index.js";

const packageDump = readFileSync(
  new URL("../fixtures/dumpsys-package.txt", import.meta.url),
  "utf8",
);

const PKG = "com.example.camera";
const CAMERA = "android.permission.CAMERA";

function recordingPort(
  handler?: (command: string) => {
    stdout: string;
    exitCode: number;
  },
) {
  const commands: string[] = [];
  return {
    commands,
    device: {
      shell: async (_endpoint: string, command: string) => {
        commands.push(command);
        return handler?.(command) ?? { stdout: "", exitCode: 0 };
      },
    },
  };
}

describe("UiDriver permission commands", () => {
  it("refuses an injected package name without sending a shell command", async () => {
    const fake = recordingPort();
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await expect(
      driver.grantPermission("com.app; rm -rf /", CAMERA),
    ).rejects.toThrow(/包名/);
    expect(fake.commands).toEqual([]);
  });

  it("refuses an injected permission name without sending a shell command", async () => {
    const fake = recordingPort();
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await expect(
      driver.grantPermission(PKG, "android.permission.CAMERA; reboot"),
    ).rejects.toThrow(/权限名/);
    expect(fake.commands).toEqual([]);
  });

  it("grants with pm after both names pass the allow-list", async () => {
    const fake = recordingPort();
    await new UiDriver(fake.device, "127.0.0.1:5555").grantPermission(
      PKG,
      CAMERA,
    );
    expect(fake.commands).toEqual([`pm grant ${PKG} ${CAMERA}`]);
  });

  it("revokes with pm after both names pass the allow-list", async () => {
    const fake = recordingPort();
    await new UiDriver(fake.device, "127.0.0.1:5555").revokePermission(
      PKG,
      CAMERA,
    );
    expect(fake.commands).toEqual([`pm revoke ${PKG} ${CAMERA}`]);
  });

  it("surfaces a pm grant SecurityException even when exitCode is 0", async () => {
    const fake = recordingPort(() => ({
      stdout:
        "Operation not allowed: java.lang.SecurityException: Package com.example.camera has not requested permission android.permission.CAMERA",
      exitCode: 0,
    }));
    await expect(
      new UiDriver(fake.device, "127.0.0.1:5555").grantPermission(PKG, CAMERA),
    ).rejects.toThrow(/SecurityException/);
    expect(fake.commands).toEqual([`pm grant ${PKG} ${CAMERA}`]);
  });

  it("reads granted=true/false from dumpsys package", async () => {
    const fake = recordingPort((command) => {
      expect(command).toBe(`dumpsys package ${PKG}`);
      return { stdout: packageDump, exitCode: 0 };
    });
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    expect(await driver.isPermissionGranted(PKG, CAMERA)).toBe(true);
    expect(
      await driver.isPermissionGranted(PKG, "android.permission.RECORD_AUDIO"),
    ).toBe(false);
    expect(
      await driver.isPermissionGranted(
        PKG,
        "android.permission.ACCESS_FINE_LOCATION",
      ),
    ).toBe(false);
  });

  it("clears app data with pm clear and requires Success", async () => {
    const fake = recordingPort(() => ({ stdout: "Success\n", exitCode: 0 }));
    await new UiDriver(fake.device, "127.0.0.1:5555").clearAppData(PKG);
    expect(fake.commands).toEqual([`pm clear ${PKG}`]);
  });

  it("does not treat a failed pm clear as success", async () => {
    const fake = recordingPort(() => ({ stdout: "Failed\n", exitCode: 0 }));
    await expect(
      new UiDriver(fake.device, "127.0.0.1:5555").clearAppData(PKG),
    ).rejects.toThrow(/Failed/);
  });
});
