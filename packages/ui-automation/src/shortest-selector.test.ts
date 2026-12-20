import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { matchOne, parseHierarchy } from "./index.js";
import { nodeAtPoint, shortestUniqueSelector } from "./shortest-selector.js";

const language1080 = readFileSync(
  new URL("../fixtures/settings-language-1080.xml", import.meta.url),
  "utf8",
);

const scaleDump = (xml: string, numerator: number, denominator: number) =>
  xml.replace(
    /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/g,
    (_match, x1, y1, x2, y2) =>
      `[${Math.round((Number(x1) * numerator) / denominator)},${Math.round((Number(y1) * numerator) / denominator)}][${Math.round((Number(x2) * numerator) / denominator)},${Math.round((Number(y2) * numerator) / denominator)}]`,
  );

describe("T16 shortest unique selector", () => {
  it("records 打开设置改语言 as text selectors that still match a different-resolution dump", () => {
    const source = parseHierarchy(language1080);
    const language = nodeAtPoint(source, 540, 560);
    const english = nodeAtPoint(source, 540, 680);
    expect(language?.text).toBe("语言");
    expect(english?.text).toBe("英语");
    const languageSelector = language
      ? shortestUniqueSelector(source, language)
      : null;
    const englishSelector = english
      ? shortestUniqueSelector(source, english)
      : null;
    expect(languageSelector).toEqual({ text: "语言" });
    expect(englishSelector).toEqual({ text: "英语" });

    const replay = parseHierarchy(scaleDump(language1080, 720, 1080));
    expect(matchOne(replay, languageSelector ?? {})?.text).toBe("语言");
    expect(matchOne(replay, englishSelector ?? {})?.text).toBe("英语");
  });

  it("does not use a shared resourceId when two rows share android:id/title", () => {
    const tree = parseHierarchy(language1080);
    const language = nodeAtPoint(tree, 540, 560);
    expect(language?.resourceId).toBe("android:id/title");
    expect(language ? shortestUniqueSelector(tree, language) : null).toEqual({
      text: "语言",
    });
  });

  it("returns null when the point misses every node so the recorder can fall back to coordinates", () => {
    const tree = parseHierarchy(language1080);
    expect(nodeAtPoint(tree, 2000, 2000)).toBeNull();
  });
});
