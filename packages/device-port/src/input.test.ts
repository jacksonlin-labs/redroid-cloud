import { describe, expect, it } from "vitest";

import {
  assertCoordinate,
  assertDevicePath,
  assertPackageName,
  assertPermissionName,
  encodeInputText,
  inputTextCommand,
  resolveKeycode,
  shellQuote,
} from "./input.js";

describe("input text encoding", () => {
  // The failure this exists to prevent: `input text` treats a literal space as
  // a terminator, so an unescaped sentence silently arrives as its first word.
  it("turns spaces into %s so a sentence survives", () => {
    expect(encodeInputText("hello world")).toBe("hello%sworld");
  });

  // A literal percent has to be escaped before the space substitution's own
  // sequences are introduced, or "100%" followed by "s" would decode as a
  // space that was never typed.
  it("escapes a literal percent first", () => {
    expect(encodeInputText("100% sure")).toBe("100%%%ssure");
  });

  it("wraps the argument so the device shell passes it through", () => {
    expect(shellQuote("a b")).toBe("'a b'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });

  // Both escapes, in the right order, for a value with everything in it.
  it("builds a command a shell cannot reinterpret", () => {
    const command = inputTextCommand(`rm -rf /; echo "pwned" & 100%`);
    expect(command.startsWith("input text '")).toBe(true);
    expect(command.endsWith("'")).toBe(true);
    // Nothing inside the quotes can end them early.
    const body = command.slice("input text '".length, -1);
    expect(body.includes("'")).toBe(false);
    expect(body).toContain("%s");
    expect(body).toContain("100%%");
  });

  it("keeps a quote from ending the argument early", () => {
    const command = inputTextCommand("don't");
    expect(command).toBe(`input text 'don'\\''t'`);
  });
});

describe("keycodes", () => {
  it("accepts friendly aliases", () => {
    expect(resolveKeycode("back")).toBe("KEYCODE_BACK");
    expect(resolveKeycode("Enter")).toBe("KEYCODE_ENTER");
    expect(resolveKeycode("volume_up")).toBe("KEYCODE_VOLUME_UP");
  });

  it("passes a full keycode or a number through", () => {
    expect(resolveKeycode("keycode_camera")).toBe("KEYCODE_CAMERA");
    expect(resolveKeycode("66")).toBe("66");
  });

  // The keycode ends up on a command line, so anything that is not a keycode
  // has to be refused rather than quoted and hoped for.
  it("refuses anything that is not a keycode", () => {
    for (const bad of ["; reboot", "KEYCODE_A; rm -rf /", "back door", ""]) {
      expect(() => resolveKeycode(bad)).toThrow();
    }
  });
});

describe("argument checks", () => {
  // A package name is the argument an agent most often derives from screen
  // content, which is the least trustworthy source it has.
  it("accepts real package names and refuses command injection", () => {
    expect(assertPackageName(" com.android.settings ")).toBe(
      "com.android.settings",
    );
    for (const bad of [
      "com.app; rm -rf /",
      "com app",
      "settings",
      "-com.app",
      "com..app",
      "",
    ]) {
      expect(() => assertPackageName(bad)).toThrow();
    }
  });

  it("requires absolute device paths and refuses traversal", () => {
    expect(assertDevicePath("/sdcard/a.txt")).toBe("/sdcard/a.txt");
    for (const bad of ["sdcard/a.txt", "/sdcard/../../etc/passwd", "../x"]) {
      expect(() => assertDevicePath(bad)).toThrow();
    }
  });

  it("refuses coordinates that are not plain whole numbers", () => {
    expect(assertCoordinate(540, "x")).toBe(540);
    for (const bad of [-1, 1.5, "540", null, undefined, 999999]) {
      expect(() => assertCoordinate(bad, "x")).toThrow();
    }
  });

  it("accepts runtime permission names and refuses command injection", () => {
    expect(assertPermissionName(" android.permission.CAMERA ")).toBe(
      "android.permission.CAMERA",
    );
    expect(
      assertPermissionName("com.google.android.gms.permission.AD_ID"),
    ).toBe("com.google.android.gms.permission.AD_ID");
    for (const bad of [
      "CAMERA",
      "android.permission.CAMERA; rm -rf /",
      "android permission CAMERA",
      "android.permission.CAMERA && reboot",
      "",
    ]) {
      expect(() => assertPermissionName(bad)).toThrow();
    }
  });
});
