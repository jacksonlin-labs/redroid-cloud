import { describe, expect, it } from "vitest";

import { canonicalJson } from "./canonical-json.js";

describe("canonicalJson", () => {
  it("sorts keys by code point and emits no whitespace", () => {
    expect(
      canonicalJson({
        b: 1,
        a: "x y",
        nested: { z: true, m: null },
        list: [2, { b: 1, a: 0 }],
      }),
    ).toBe(
      '{"a":"x y","b":1,"list":[2,{"a":0,"b":1}],"nested":{"m":null,"z":true}}',
    );
  });

  it("rejects values JSON would silently drop or mis-encode", () => {
    expect(() => canonicalJson({ a: undefined })).toThrow(/undefined/);
    expect(() => canonicalJson(Number.NaN)).toThrow(/non-finite/);
    expect(() => canonicalJson(new Date("2026-01-01T00:00:00.000Z"))).toThrow(
      /non-plain/,
    );
  });
});
