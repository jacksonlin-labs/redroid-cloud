import { SYSTEM_OPEN_TARGETS } from "@redroid/shared";
import {
  SETTINGS_SHORTCUT_IDS,
  settingsShortcutTargets,
} from "@redroid/redroid-contract";
import { describe, expect, it } from "vitest";

describe("recorded quick-launch buttons", () => {
  it("script targets are exactly the workspace buttons the bridge opens", () => {
    // @redroid/shared cannot import @redroid/redroid-contract, so the step enum is
    // a copy; this keeps a new button from being unrecordable or unreplayable.
    expect([...SYSTEM_OPEN_TARGETS].sort()).toEqual(
      [...SETTINGS_SHORTCUT_IDS].sort(),
    );
    expect(Object.keys(settingsShortcutTargets).sort()).toEqual(
      [...SETTINGS_SHORTCUT_IDS].sort(),
    );
  });
});
