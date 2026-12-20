import { beforeAll, describe, expect, it, vi } from "vitest";

let i18n: typeof import("./i18n").default;

beforeAll(async () => {
  vi.stubGlobal("window", {
    localStorage: { getItem: () => null, setItem: () => undefined },
  });
  vi.stubGlobal("document", { documentElement: { lang: "" } });
  i18n = (await import("./i18n")).default;
});

function leafMap(
  value: unknown,
  prefix = "",
  into: Record<string, string> = {},
): Record<string, string> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      leafMap(child, prefix ? `${prefix}.${key}` : key, into);
    }
    return into;
  }
  if (prefix && typeof value === "string") into[prefix] = value;
  return into;
}

const cjk = /[\u4e00-\u9fff]/;

describe("i18n resources", () => {
  it("keeps the English bundle in lockstep with Chinese", () => {
    const zh = leafMap(i18n.getResourceBundle("zh-CN", "translation"));
    const en = leafMap(i18n.getResourceBundle("en", "translation"));
    const missing = Object.keys(zh).filter((path) => !(path in en));
    const extra = Object.keys(en).filter((path) => !(path in zh));
    expect(missing, "English is missing these keys").toEqual([]);
    expect(extra, "English has keys that Chinese does not").toEqual([]);
  });

  it("does not leave Chinese glyphs in the English bundle", () => {
    const en = leafMap(i18n.getResourceBundle("en", "translation"));
    const leaked = Object.entries(en)
      .filter(([path, value]) => path !== "common.chinese" && cjk.test(value))
      .map(([path, value]) => `${path}: ${value}`);
    expect(leaked).toEqual([]);
  });
});
