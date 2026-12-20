import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  COORDINATE_STEP_COMMENT,
  formatScriptDraft,
  materializeSession,
  parseScriptDraft,
} from "./session-script.js";

const language1080 = readFileSync(
  new URL(
    "../../../../../packages/ui-automation/fixtures/settings-language-1080.xml",
    import.meta.url,
  ),
  "utf8",
);

// Real uiautomator dump: A14 Settings > Network & internet (LAN, 2026-09-24).
const networkA14 = readFileSync(
  new URL(
    "../../../../../packages/ui-automation/fixtures/a14-network-internet.xml",
    import.meta.url,
  ),
  "utf8",
);

describe("T16-fix-2 recording what was actually tapped", () => {
  const record = (points: Array<[number, number]>) =>
    materializeSession({
      name: "recorded",
      gestures: points.map(([x, y]) => ({
        type: "tap",
        x,
        y,
        xml: networkA14,
      })),
    });

  it("records taps on the device's navigation bar as back / home / recents", () => {
    // LAN recording: these became ui.click navigationBarBackground, which
    // clicks a background and never goes back or home.
    const { definition, coordinateStepIds } = record([
      [215, 2342],
      [528, 2338],
      [1000, 2340],
    ]);
    expect(definition.steps).toEqual([
      { id: "s1", type: "input.key", key: "back" },
      { id: "s2", type: "input.key", key: "home" },
      { id: "s3", type: "input.key", key: "recents" },
    ]);
    expect(coordinateStepIds).toEqual([]);
  });

  it("names a tap by the label it hit, or by the row's label on blank row space", () => {
    const { definition } = record([
      [279, 610],
      [900, 610],
      [73, 136],
    ]);
    expect(definition.steps).toEqual([
      { id: "s1", type: "ui.click", selector: { text: "Internet" } },
      { id: "s2", type: "ui.click", selector: { text: "Internet" } },
      { id: "s3", type: "ui.click", selector: { description: "Navigate up" } },
    ]);
  });

  it("never uses window decoration as a selector", () => {
    const { definition } = record([[540, 20]]);
    const step = definition.steps[0]!;
    if (step.type === "ui.click")
      expect(step.selector.resourceId).not.toMatch(
        /navigationBarBackground|statusBarBackground|^android:id\/content$/,
      );
  });
});

describe("T16 session save-as-script", () => {
  it("turns a recorded 打开设置改语言 sequence into selector clicks", () => {
    const { definition, coordinateStepIds } = materializeSession({
      name: "change-language",
      gestures: [
        { type: "app.launch", packageName: "com.android.settings" },
        { type: "tap", x: 540, y: 560, xml: language1080 },
        { type: "tap", x: 540, y: 680, xml: language1080 },
      ],
    });
    expect(coordinateStepIds).toEqual([]);
    expect(definition.steps).toEqual([
      {
        id: "s1",
        type: "app.launch",
        packageName: "com.android.settings",
        clearTask: true,
      },
      { id: "s2", type: "ui.click", selector: { text: "语言" } },
      { id: "s3", type: "ui.click", selector: { text: "英语" } },
    ]);
  });

  it("annotates coordinate fallbacks with the required comment in the draft", () => {
    const { definition, coordinateStepIds } = materializeSession({
      name: "miss",
      gestures: [{ type: "tap", x: 12, y: 34, xml: null }],
    });
    expect(coordinateStepIds).toEqual(["s1"]);
    expect(definition.steps[0]).toEqual({
      id: "s1",
      type: "input.tap",
      x: 12,
      y: 34,
    });
    const draft = formatScriptDraft(definition, coordinateStepIds);
    expect(draft).toContain(`// ${COORDINATE_STEP_COMMENT}`);
    expect(parseScriptDraft(draft).steps[0]).toEqual(definition.steps[0]);
  });
});

describe("T16-fix-3 recording the quick-launch buttons", () => {
  it("records 「系统设置」 and the other buttons as system.open steps", () => {
    const { definition, coordinateStepIds } = materializeSession({
      name: "shortcuts",
      gestures: [
        { type: "system.open", target: "system-settings" },
        { type: "system.open", target: "wifi" },
      ],
    });
    expect(definition.steps).toEqual([
      { id: "s1", type: "system.open", target: "system-settings" },
      { id: "s2", type: "system.open", target: "wifi" },
    ]);
    expect(coordinateStepIds).toEqual([]);
  });
});
