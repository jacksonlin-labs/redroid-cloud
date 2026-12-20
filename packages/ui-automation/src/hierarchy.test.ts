import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  describeSelector,
  matchAll,
  matchOne,
  parseHierarchy,
} from "./index.js";

const inline = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="登录" resource-id="com.app:id/login" class="android.widget.Button" package="com.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[100,200][300,280]" />
    <node index="1" text="" resource-id="" class="android.widget.ImageButton" package="com.app" content-desc="返回" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[0,0][80,80]" />
    <node index="2" text="余额 &lt;100" resource-id="" class="android.widget.TextView" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[40,400][500,440]" />
    <node index="3" text="it&#39;s fine" resource-id="" class="android.widget.TextView" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[40,460][500,500]" />
    <node index="4" text="" resource-id="" class="android.view.View" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][0,0]" />
  </node>
</hierarchy>`;

const settingsZh = readFileSync(
  new URL("../fixtures/settings-zh.xml", import.meta.url),
  "utf8",
);
const recycler = readFileSync(
  new URL("../fixtures/recyclerview-nested.xml", import.meta.url),
  "utf8",
);
const launcher = readFileSync(
  new URL("../../mcp-tools/fixtures/launcher-dump.xml", import.meta.url),
  "utf8",
);

describe("parseHierarchy", () => {
  it("keeps parent/child nesting instead of flattening the dump", () => {
    const tree = parseHierarchy(inline);
    expect(tree.rotation).toBe(0);
    expect(tree.children).toHaveLength(1);
    expect(tree.children[0]?.className).toBe("android.widget.FrameLayout");
    expect(tree.children[0]?.children.map((node) => node.text)).toEqual([
      "登录",
      "",
      "余额 <100",
      "it's fine",
      "",
    ]);
  });

  // &amp; has to be decoded last, or "&amp;lt;" would turn into "<" and the
  // dump would report text the screen never showed.
  it("decodes &amp; and &#39; in the same order as the existing dump parser", () => {
    const tree = parseHierarchy(
      '<hierarchy rotation="0"><node text="a &amp;lt; b" clickable="true" bounds="[0,0][10,10]" /></hierarchy>',
    );
    expect(tree.children[0]?.text).toBe("a &lt; b");
  });
});

describe("selector matching", () => {
  const tree = parseHierarchy(inline);

  it("matches text exactly", () => {
    expect(matchOne(tree, { text: "登录" })?.resourceId).toBe(
      "com.app:id/login",
    );
  });

  it("matches textContains without requiring the full label", () => {
    expect(matchOne(tree, { textContains: "余额" })?.text).toBe("余额 <100");
  });

  it("treats textMatches as a JavaScript regex source string", () => {
    expect(matchOne(tree, { textMatches: "^登.+" })?.text).toBe("登录");
  });

  it("matches resourceId", () => {
    expect(matchOne(tree, { resourceId: "com.app:id/login" })?.text).toBe(
      "登录",
    );
  });

  it("skips zero-area nodes, which can be neither tapped nor read", () => {
    const zero = tree.children[0]?.children.find(
      (node) => node.bounds.x2 <= node.bounds.x1,
    );
    expect(zero?.className).toBe("android.view.View");
    expect(matchAll(tree, { className: "android.view.View" })).toEqual([]);
    expect(matchOne(tree, { className: "android.view.View" })).toBeNull();
  });
});

describe("child and sibling chains", () => {
  const tree = parseHierarchy(recycler);

  it("resolves child inside a nested RecyclerView", () => {
    const bluetooth = matchOne(tree, {
      className: "androidx.recyclerview.widget.RecyclerView",
      resourceId: "com.android.settings:id/nested_list",
      child: { text: "蓝牙" },
    });
    expect(bluetooth?.text).toBe("蓝牙");
    expect(bluetooth?.path).toEqual([0, 0, 1, 0, 0]);
  });

  it("resolves sibling among the same parent children", () => {
    const toggle = matchOne(tree, {
      text: "Wi‑Fi",
      sibling: { className: "android.widget.Switch" },
    });
    expect(toggle?.resourceId).toBe("android:id/switch_widget");
    expect(toggle?.checked).toBe(true);
  });

  it("takes a negative index from the end of the current match set", () => {
    const lastConfirm = matchOne(tree, { text: "确定", index: -1 });
    expect(lastConfirm?.resourceId).toBe("android:id/button2");
    expect(matchOne(tree, { text: "确定", index: 0 })?.resourceId).toBe(
      "android:id/button1",
    );
  });
});

describe("settings fixture, Chinese title", () => {
  const tree = parseHierarchy(settingsZh);
  const bounds = { x1: 120, y1: 96, x2: 360, y2: 192 };

  // The whole point of selector matching: a 720p/1080p change must not
  // require rewriting the selector, but the centre still has to be the
  // arithmetic centre of the dump's bounds, not a guessed tap point.
  it("returns a centre that matches hand calculation of the dump bounds", () => {
    const settings = matchOne(tree, { text: "设置" });
    expect(settings).toMatchObject({
      text: "设置",
      centerX: Math.round((bounds.x1 + bounds.x2) / 2),
      centerY: Math.round((bounds.y1 + bounds.y2) / 2),
    });
    expect(settings?.centerX).toBe(240);
    expect(settings?.centerY).toBe(144);
  });
});

describe("real device dump", () => {
  const tree = parseHierarchy(launcher);

  it("finds Camera with a centre inside the 1080x2400 screen", () => {
    const camera = matchOne(tree, { text: "Camera" });
    expect(camera?.clickable).toBe(true);
    expect(camera?.centerX).toBe(Math.round((851 + 1057) / 2));
    expect(camera?.centerY).toBe(Math.round((2106 + 2272) / 2));
  });
});

describe("describeSelector", () => {
  it("includes the fields a timeout message will need to quote", () => {
    expect(
      describeSelector({
        text: "设置",
        child: { resourceId: "android:id/title" },
      }),
    ).toContain('text="设置"');
    expect(
      describeSelector({
        text: "设置",
        child: { resourceId: "android:id/title" },
      }),
    ).toContain("child(");
    expect(describeSelector({ ocr: { text: "登录" } })).toContain(
      'ocr:text(text="登录")',
    );
  });
});

describe("ocr:text is not a dump selector", () => {
  it("refuses to match ocr:text against the UI tree", () => {
    const tree = parseHierarchy(inline);
    expect(() => matchAll(tree, { ocr: { text: "登录" } })).toThrow(/ocr:text/);
  });
});
