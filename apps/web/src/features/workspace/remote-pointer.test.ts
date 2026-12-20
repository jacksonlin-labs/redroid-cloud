import { describe, expect, it } from "vitest";

import { allocateRemoteContact, mapRemotePointer } from "./remote-pointer.js";

const rect = { left: 100, top: 50, width: 400, height: 200 };

describe("remote workspace pointer mapping", () => {
  it("preserves unrotated normalized coordinates", () => {
    expect(mapRemotePointer(rect, 200, 100, 0)).toEqual({ x: 0.25, y: 0.25 });
  });

  it("maps all rotations using the legacy screen coordinate contract", () => {
    expect(mapRemotePointer(rect, 200, 100, 90)).toEqual({ x: 0.75, y: 0.25 });
    expect(mapRemotePointer(rect, 200, 100, 180)).toEqual({ x: 0.75, y: 0.75 });
    expect(mapRemotePointer(rect, 200, 100, 270)).toEqual({ x: 0.25, y: 0.75 });
  });

  it("clamps pointers that leave the visible screen", () => {
    expect(mapRemotePointer(rect, 0, 500, 90)).toEqual({ x: 0, y: 0 });
  });
});

describe("remote contact allocation", () => {
  it("starts every gesture at device contact zero regardless of browser pointer id", () => {
    expect(allocateRemoteContact(new Set())).toBe(0);
    expect(allocateRemoteContact(new Set([0, 1, 3]))).toBe(2);
    expect(allocateRemoteContact(new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBe(
      null,
    );
  });
});
