import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { boundText } from "./truncate.js";
import { parseUiDump } from "./ui-dump.js";

describe("bounding output", () => {
  it("leaves short output alone", () => {
    expect(boundText("hello")).toEqual({
      text: "hello",
      truncated: false,
      omittedLines: 0,
    });
  });

  // Logcat and command output both put the interesting part last, so a
  // head-biased cut would reliably throw away the failure.
  it("keeps the tail and says how much it dropped", () => {
    const lines = Array.from({ length: 500 }, (_, index) => `line-${index}`);
    const bounded = boundText(lines.join("\n"), 200);

    expect(bounded.truncated).toBe(true);
    expect(bounded.omittedLines).toBeGreaterThan(400);
    expect(bounded.text).toContain("已截断");
    expect(bounded.text).toContain("line-499");
    expect(bounded.text).not.toContain("line-0\n");
  });

  // A model that cannot tell truncation from the end of the output will draw
  // conclusions from a fragment.
  it("never returns a silent fragment", () => {
    const bounded = boundText("x".repeat(5000), 100);
    expect(bounded.text.startsWith("[已截断")).toBe(true);
  });

  it("cuts on a line boundary so no half line is reported as a line", () => {
    const bounded = boundText(
      ["aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"].join("\n"),
      15,
    );
    expect(bounded.text).toContain("cccccccccc");
    expect(bounded.text).not.toContain("bbbbb\n");
  });
});

describe("ui dump pruning", () => {
  const xml = `<?xml version='1.0'?><hierarchy rotation="0">
    <node index="0" text="" resource-id="" class="android.widget.FrameLayout" clickable="false" scrollable="false" checkable="false" bounds="[0,0][1080,2400]" />
    <node index="1" text="登录" resource-id="com.app:id/login" class="android.widget.Button" clickable="true" scrollable="false" checkable="false" bounds="[100,200][300,280]" />
    <node index="2" text="" content-desc="返回" class="android.widget.ImageButton" clickable="true" scrollable="false" checkable="false" bounds="[0,0][80,80]" />
    <node index="3" text="余额 &lt;100" resource-id="" class="android.widget.TextView" clickable="false" scrollable="false" checkable="false" bounds="[40,400][500,440]" />
    <node index="4" text="" resource-id="" class="android.view.View" clickable="false" scrollable="false" checkable="false" bounds="[0,0][0,0]" />
  </hierarchy>`;

  it("keeps actionable and labelled nodes, drops layout", () => {
    const nodes = parseUiDump(xml);
    expect(nodes).toHaveLength(3);
    expect(nodes.map((node) => node.text || node.contentDesc)).toEqual([
      "登录",
      "返回",
      "余额 <100",
    ]);
  });

  it("gives a centre point a tap can use directly", () => {
    const [button] = parseUiDump(xml);
    expect(button).toMatchObject({ centerX: 200, centerY: 240 });
  });

  it("drops zero-area nodes, which can be neither tapped nor read", () => {
    expect(parseUiDump(xml).some((node) => node.bounds === "[0,0][0,0]")).toBe(
      false,
    );
  });

  // &amp; has to be decoded last, or "&amp;lt;" would turn into "<" and the
  // dump would report text the screen never showed.
  it("decodes entities in the right order", () => {
    const nodes = parseUiDump(
      '<node text="a &amp;lt; b" clickable="true" bounds="[0,0][10,10]" />',
    );
    expect(nodes[0]?.text).toBe("a &lt; b");
  });

  it("returns nothing for a self-drawn surface rather than inventing nodes", () => {
    expect(parseUiDump('<hierarchy rotation="0" />')).toEqual([]);
  });
});

// A hand-written fixture only contains the cases its author thought of. This
// one is the raw output of `uiautomator dump` from a real instance, and it
// carries something a hand-written one would not: most of the tree is layout.
describe("ui dump pruning, against a real device", () => {
  const xml = readFileSync(
    new URL("../fixtures/launcher-dump.xml", import.meta.url),
    "utf8",
  );

  it("keeps only what an agent can act on or read", () => {
    const raw = (xml.match(/<node/g) ?? []).length;
    const nodes = parseUiDump(xml);

    expect(raw).toBeGreaterThan(20);
    // The whole reason ui_dump exists rather than handing back the XML.
    expect(nodes.length).toBeLessThan(raw / 2);
    expect(nodes.length).toBeGreaterThan(0);
  });

  it("finds the launcher icons with usable centre coordinates", () => {
    const nodes = parseUiDump(xml);
    const camera = nodes.find((node) => node.text === "Camera");

    expect(camera).toBeDefined();
    expect(camera?.clickable).toBe(true);
    // Inside a 1080x2400 screen, which is what the instance reports.
    expect(camera!.centerX).toBeGreaterThan(0);
    expect(camera!.centerX).toBeLessThan(1080);
    expect(camera!.centerY).toBeGreaterThan(0);
    expect(camera!.centerY).toBeLessThan(2400);
  });

  it("keeps the scrollable workspace, which is how an agent scrolls", () => {
    expect(parseUiDump(xml).some((node) => node.scrollable)).toBe(true);
  });
});
